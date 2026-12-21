import { test, expect, type Page, type Locator } from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import { auditPage, type AuditResult, type Finding, type PrimarySpec } from "../lib/audit";

/**
 * Drives the whole game (difficulty -> help -> draft -> seasons -> champion) on one device and audits
 * every screen like a user would. Writes <OUT_DIR>/<device>/NN-step.png and <OUT_DIR>/<device>/steps.json;
 * scripts/report.mjs merges those into report.json, summary.md and contact sheets.
 */

const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join(__dirname, "..", "out"));
const SEED = process.env.SEED || "E2EUX01";
const SIM_TIMEOUT_MS = Number(process.env.SIM_TIMEOUT_S || 420) * 1000;
const MAX_SEASONS = Number(process.env.MAX_SEASONS || 10);
const FULLPAGE = process.env.FULLPAGE === "1";
const POSITIONS = ["PG", "SG", "SF", "PF", "C"] as const;

interface StepRecord {
  n: number;
  name: string;
  file: string;
  fullFile?: string;
  status: "pass" | "warn" | "fail";
  note?: string;
  primary: string[];
  findings: Finding[];
  metrics: AuditResult["metrics"];
  scope: string;
  targetsChecked: number;
  consoleErrors: string[];
  tMs: number;
}

const P = (selector: string, label: string, severity: "fail" | "warn" = "fail"): PrimarySpec => ({ selector, label, severity });

test("full game flow, audited at every step", async ({ page, isMobile, hasTouch, browserName }, testInfo) => {
  const deviceId = testInfo.project.name;
  const meta = testInfo.project.metadata as { label: string; klass: string };
  const devDir = path.join(OUT_DIR, deviceId);
  fs.rmSync(devDir, { recursive: true, force: true });
  fs.mkdirSync(devDir, { recursive: true });

  const vp = page.viewportSize()!;
  const touch = !!hasTouch;
  const t0 = Date.now();
  const steps: StepRecord[] = [];
  const pendingErrors: string[] = [];
  const flowNotes: string[] = [];
  let seasonsPlayed = 0;
  let reachedChampion = false;
  let flowError: string | null = null;

  page.on("console", (msg) => {
    if (msg.type() === "error") pendingErrors.push(`console.error: ${msg.text().slice(0, 300)}`);
  });
  page.on("pageerror", (err) => pendingErrors.push(`pageerror: ${String(err.message || err).slice(0, 300)}`));
  page.on("requestfailed", (req) => {
    const f = req.failure()?.errorText || "";
    if (!/ERR_ABORTED|cancelled/i.test(f)) pendingErrors.push(`requestfailed: ${req.url()} ${f}`);
  });

  const writeResult = () => {
    const status = flowError ? "error" : steps.some((s) => s.status === "fail") ? "fail" : steps.some((s) => s.status === "warn") ? "warn" : "pass";
    const result = {
      device: deviceId,
      label: meta.label,
      klass: meta.klass,
      browser: browserName,
      viewport: vp,
      isMobile,
      hasTouch,
      seed: SEED,
      baseURL: testInfo.project.use.baseURL,
      startedAt: new Date(t0).toISOString(),
      durationMs: Date.now() - t0,
      seasonsPlayed,
      reachedChampion,
      flowError,
      flowNotes,
      status,
      steps,
    };
    fs.writeFileSync(path.join(devDir, "steps.json"), JSON.stringify(result, null, 2));
  };

  const settle = async () => {
    await page.waitForTimeout(250);
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))).catch(() => {});
  };

  const step = async (name: string, primary: PrimarySpec[] = [], note?: string) => {
    await settle();
    const n = steps.length + 1;
    const base = `${String(n).padStart(2, "0")}-${name}`;
    let audit: AuditResult;
    try {
      audit = await page.evaluate(auditPage, { expectedWidth: vp.width, touch, primary, minTarget: 32, minFont: 11 });
    } catch (e) {
      audit = { metrics: {}, findings: [{ check: "audit", severity: "fail", message: `audit crashed: ${String(e).slice(0, 300)}` }], targetsChecked: 0, scope: "?" };
    }
    await page.screenshot({ path: path.join(devDir, `${base}.png`) });
    let fullFile: string | undefined;
    if (FULLPAGE) {
      fullFile = `${base}.full.png`;
      await page.screenshot({ path: path.join(devDir, fullFile), fullPage: true }).catch(() => (fullFile = undefined));
    }
    const consoleErrors = pendingErrors.splice(0);
    const findings = [...audit.findings];
    if (consoleErrors.length) findings.push({ check: "console", severity: "fail", message: `${consoleErrors.length} console/page error(s) since the previous step.`, items: consoleErrors.slice(0, 10) });
    const status = findings.some((f) => f.severity === "fail") ? "fail" : findings.some((f) => f.severity === "warn") ? "warn" : "pass";
    steps.push({
      n,
      name,
      file: `${base}.png`,
      fullFile,
      status,
      note,
      primary: primary.map((p) => p.selector),
      findings,
      metrics: audit.metrics,
      scope: audit.scope,
      targetsChecked: audit.targetsChecked,
      consoleErrors,
      tMs: Date.now() - t0,
    });
    writeResult();
  };

  /** First visible element for a selector (the redesign may render duplicates for different layouts). */
  const firstVisible = async (selector: string): Promise<Locator | null> => {
    const all = page.locator(selector);
    const count = await all.count();
    for (let i = 0; i < count; i++) {
      const l = all.nth(i);
      if (await l.isVisible().catch(() => false)) return l;
    }
    return null;
  };
  const isShown = async (selector: string) => (await firstVisible(selector)) !== null;
  /**
   * Tap/click like a user. If Playwright can't (covered, outside the viewport, never stable) that is a UX FAIL on the
   * screen we're on: record it on the latest step with Playwright's reason, then dispatch the click so the flow can
   * continue and the remaining screens still get audited.
   */
  const press = async (l: Locator, what: string, quiet = false) => {
    // Playwright's WebKit can't hit-test a page whose visual scale != 1 (e.g. <meta viewport width=1200>); every tap
    // "is intercepted by <html>". Real Safari users can tap a zoomed-out page, and the viewport check already fails it.
    if (browserName === "webkit") {
      const scale = await page.evaluate(() => window.visualViewport?.scale ?? 1).catch(() => 1);
      if (Math.abs(scale - 1) > 0.02) {
        if (!flowNotes.some((n) => n.startsWith("WebKit"))) flowNotes.push(`WebKit: page is zoomed to ${scale.toFixed(2)}, taps dispatched directly (Playwright WebKit can't hit-test a scaled page)`);
        await l.dispatchEvent("click");
        return;
      }
    }
    try {
      if (touch) await l.tap({ timeout: 6000 });
      else await l.click({ timeout: 6000 });
    } catch (e) {
      const lines = String((e as Error).message ?? e).replace(/\u001b\[[0-9;]*m/g, "").split("\n").map((x) => x.trim());
      const why = [...new Set(lines.filter((x) => /intercepts pointer events|outside of the viewport|not stable|not visible|not enabled|detached/.test(x)))];
      const reason = why.slice(-3).join(" | ") || lines[0];
      if (quiet) {
        flowNotes.push(`couldn't ${touch ? "tap" : "click"} ${what} (${reason.slice(0, 160)}); dispatched`);
        await l.dispatchEvent("click");
        return;
      }
      const last = steps[steps.length - 1];
      const f: Finding = { check: "tap", severity: "fail", message: `A user can't ${touch ? "tap" : "click"} ${what}: ${reason.slice(0, 400)}` };
      if (last) {
        last.findings.push(f);
        last.status = "fail";
      } else flowNotes.push(f.message);
      writeResult();
      await l.dispatchEvent("click");
    }
  };
  const tap = async (selector: string) => {
    const l = await firstVisible(selector);
    if (!l) throw new Error(`No visible element for ${selector}`);
    await press(l, selector);
  };
  const waitShown = async (selector: string, timeout = 15_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await isShown(selector)) return true;
      await page.waitForTimeout(200);
    }
    return false;
  };
  const waitAny = async (selectors: string[], timeout: number): Promise<string | null> => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      for (const s of selectors) if (await isShown(s)) return s;
      await page.waitForTimeout(400);
    }
    return null;
  };

  /** Pool cells with position and cost, from data-pos/data-cost or (fallback) the current $5..$1 x PG..C grid. */
  const poolCells = async () =>
    page.evaluate((positions) => {
      const cells = Array.from(document.querySelectorAll<HTMLElement>("[data-select-player]"));
      const out: { id: string; pos: string | null; cost: number | null; visible: boolean; assigned: boolean }[] = [];
      const gridCells = Array.from(document.querySelectorAll<HTMLElement>(".simple-grid > .sg-cell"));
      for (const el of cells) {
        let pos = el.dataset.pos ?? null;
        let cost = el.dataset.cost ? Number(el.dataset.cost) : null;
        if (pos == null || cost == null) {
          const i = gridCells.indexOf(el);
          if (i >= 0) {
            pos = pos ?? positions[i % 5];
            cost = cost ?? 5 - Math.floor(i / 5);
          }
        }
        const r = el.getBoundingClientRect();
        out.push({
          id: el.dataset.selectPlayer!,
          pos,
          cost,
          visible: r.width > 0 && r.height > 0,
          assigned: el.classList.contains("sg-assigned") || el.getAttribute("aria-pressed") === "true" || el.dataset.assigned === "1",
        });
      }
      return out;
    }, POSITIONS as unknown as string[]);

  const selectPoolPlayer = async (id: string) => {
    await tap(`[data-select-player="${id}"]`);
    await settle();
  };

  const ensureSettings = async (): Promise<"inline" | "sheet" | "missing"> => {
    if (await isShown("#multiplier")) return "inline";
    if (await isShown("#settings-btn")) {
      await tap("#settings-btn");
      if (await waitShown("#multiplier", 5000)) return "sheet";
    }
    return "missing";
  };
  const closeSettings = async (mode: string) => {
    if (mode === "sheet" && (await isShown("#settings-close"))) {
      await tap("#settings-close");
      await settle();
    }
  };

  try {
    // Diagnostic: pretend the page had <meta viewport width=device-width> to see what breaks underneath a zoom-out.
    if (process.env.FORCE_DEVICE_WIDTH === "1") {
      flowNotes.push("DIAGNOSTIC: meta viewport forced to width=device-width,initial-scale=1");
      await page.addInitScript(() => {
        const fix = () => {
          const m = document.querySelector('meta[name="viewport"]');
          if (m && m.getAttribute("content") !== "width=device-width, initial-scale=1") m.setAttribute("content", "width=device-width, initial-scale=1");
        };
        new MutationObserver(fix).observe(document, { childList: true, subtree: true });
        document.addEventListener("DOMContentLoaded", fix);
      });
    }

    // ------------------------------------------------------------ 1-2: load, difficulty, first-visit help
    await page.goto(`./?seed=${encodeURIComponent(SEED)}`);
    const first = await waitAny(["[data-pick-diff]", "#help-done", "#submit-draft"], 120_000);
    if (!first) throw new Error("App never showed the difficulty screen, help panel or draft (data load failed?)");

    for (let guard = 0; guard < 4; guard++) {
      if (await isShown('[data-pick-diff="casual"]')) {
        await step("difficulty", [P('[data-pick-diff="casual"]', "Casual card"), P('[data-pick-diff="elite"]', "Elite card (last choice)", "warn")]);
        await tap('[data-pick-diff="casual"]');
        await waitAny(["#help-done", "#submit-draft"], 15_000);
      } else if (await isShown("#help-done")) {
        await step("help-first-visit", [P("#help-done", "Help 'Got it'")]);
        await tap("#help-done");
        await settle();
      } else break;
    }
    if (!(await waitShown("#submit-draft", 15_000))) throw new Error("Draft screen (#submit-draft) did not appear after difficulty/help");

    // ------------------------------------------------------------ 3: draft screen + handicap
    await step("draft-start", [P("#submit-draft", "Start Season")]);
    const settingsMode = await ensureSettings();
    if (settingsMode === "missing") throw new Error("Handicap input #multiplier not visible, and no #settings-btn opens it");
    if (settingsMode === "sheet") await step("settings", [P("#settings-close", "Settings close"), P("#multiplier", "Handicap input")]);
    const mult = (await firstVisible("#multiplier"))!;
    await mult.fill("999");
    await mult.evaluate((el: HTMLInputElement) => {
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    flowNotes.push(`handicap set to 999 via ${settingsMode} settings`);
    await closeSettings(settingsMode);

    // ------------------------------------------------------------ 4: initial draft, $2 at every position
    let cells = await poolCells();
    if (!cells.length) throw new Error("No [data-select-player] cells in the draft pool");
    if (cells.some((c) => c.pos == null || c.cost == null)) flowNotes.push("some pool cells lack data-pos/data-cost and couldn't be parsed from the grid");
    let firstPick = true;
    for (const pos of POSITIONS) {
      cells = await poolCells();
      const atPos = cells.filter((c) => c.pos === pos);
      const pick = atPos.find((c) => c.cost === 2) ?? atPos.find((c) => c.cost === 1) ?? atPos.sort((a, b) => (a.cost ?? 9) - (b.cost ?? 9))[0];
      if (!pick) throw new Error(`No pool player for ${pos}`);
      if (pick.cost !== 2) flowNotes.push(`no $2 ${pos}; picked $${pick.cost}`);
      await selectPoolPlayer(pick.id);
      if (!(await waitShown(`[data-replace-slot="${pos}"]`, 5000))) throw new Error(`Assign button [data-replace-slot="${pos}"] did not appear after selecting ${pick.id}`);
      if (firstPick) {
        // With a player selected the main action is Assign; Start Season may sit under a detail sheet (WARN only).
        await step("draft-first-selected", [P(`[data-replace-slot="${pos}"]`, `Assign to ${pos}`), P("#submit-draft", "Start Season", "warn")]);
        firstPick = false;
      }
      await tap(`[data-replace-slot="${pos}"]`);
      await settle();
    }
    const submit = page.locator("#submit-draft").first();
    await expect(submit, "Start Season should be enabled with a full $10 roster").toBeEnabled({ timeout: 5000 });
    await step("draft-full", [P("#submit-draft", "Start Season")]);

    // help panel, all three pages
    if (await isShown("#help-btn")) {
      await tap("#help-btn");
      if (await waitShown("#help-done", 5000)) {
        await step("help-p1", [P("#help-done", "Help 'Got it'"), P("#help-page-3", "Help page tabs", "warn")]);
        for (const pg of [2, 3]) {
          if (await isShown(`#help-page-${pg}`)) {
            await tap(`#help-page-${pg}`);
            await step(`help-p${pg}`, [P("#help-done", "Help 'Got it'")]);
          } else flowNotes.push(`#help-page-${pg} not visible`);
        }
        await tap("#help-done");
        await settle();
      } else flowNotes.push("#help-btn did not open the help panel");
    } else flowNotes.push("#help-btn not visible on the draft screen");

    // re-check handicap survived the help panel re-render
    {
      const mode = await ensureSettings();
      const v = mode !== "missing" ? await (await firstVisible("#multiplier"))!.inputValue() : "?";
      if (v !== "999") {
        const m = (await firstVisible("#multiplier"))!;
        await m.fill("999");
        await m.evaluate((el: HTMLInputElement) => el.dispatchEvent(new Event("input", { bubbles: true })));
        flowNotes.push(`handicap had reset to "${v}", set again`);
      }
      await closeSettings(mode);
    }

    // ------------------------------------------------------------ 5-8: seasons
    for (let season = 1; season <= MAX_SEASONS; season++) {
      await tap("#submit-draft");
      // mid-simulation snapshot (first season only, it repeats otherwise)
      if (season === 1) {
        const done = (await isShown("#close-result")) || (await isShown("#continue-to-draft")) || (await isShown("#champ-close"));
        if (!done) await step("sim-progress", [], "mid-simulation");
        else flowNotes.push("season 1 finished before a mid-simulation screenshot");
      }
      const end = await waitAny(["#close-result", "#continue-to-draft", "#champ-close"], SIM_TIMEOUT_MS);
      if (!end) throw new Error(`Season ${season} did not finish within ${SIM_TIMEOUT_MS / 1000}s (no #close-result / #champ-close)`);
      seasonsPlayed = season;

      if (end === "#champ-close") {
        reachedChampion = true;
        break;
      }

      await step(`season${season}-result`, [P(end, "Season result continue")]);
      await tap(end);
      await settle();

      if (await waitShown("#next-season", 5000)) {
        await step(`season${season}-standings`, [P("#next-season", "Free Agency")]);
        if (season === 1) {
          const team = await firstVisible("[data-team]");
          if (team) {
            await press(team, "a standings row [data-team]");
            if (await waitShown("#close-team-popup", 5000)) {
              await step(`season${season}-team-popup`, [P("#close-team-popup", "Close team popup")]);
              await tap("#close-team-popup");
              await settle();
            } else flowNotes.push("tapping a [data-team] row did not open #close-team-popup");
          } else flowNotes.push("no visible [data-team] standings row");
        }
        await tap("#next-season");
      } else if (!(await isShown("#submit-draft"))) {
        throw new Error(`After closing the season ${season} result, neither #next-season nor #submit-draft is visible`);
      }

      if (!(await waitShown("#submit-draft", 10_000))) throw new Error(`Free agency (#submit-draft) did not appear before season ${season + 1}`);
      const fa = `fa${season + 1}`;
      await step(fa, [P("#submit-draft", "Start Season")]);

      if (season === 1) {
        // compare view: select a pool player whose slot is already filled
        cells = await poolCells();
        const cand = cells.find((c) => c.visible && !c.assigned && c.pos) ?? cells.find((c) => c.visible);
        if (cand) {
          await selectPoolPlayer(cand.id);
          await step(`${fa}-compare`, [P(`[data-replace-slot${cand.pos ? `="${cand.pos}"` : ""}]`, "Replace button"), P("#submit-draft", "Start Season", "warn")]);
          // deselect without assigning, so the budget stays valid: the detail sheet's close (#detail-close) if there
          // is one, else tap the same player again (it toggles)
          if (await isShown("#detail-close")) await tap("#detail-close");
          else {
            const again = await firstVisible(`[data-select-player="${cand.id}"]`);
            if (again) await press(again, "the selected pool player (to deselect)", true);
          }
          await settle();
        } else flowNotes.push("no pool player to open the compare view");

        let ageUp = await firstVisible("[data-age-up]");
        if (!ageUp) {
          // the redesign may only show Age Up after tapping a roster slot
          const slot = await firstVisible("[data-slot-click]");
          if (slot) {
            await press(slot, "a roster slot [data-slot-click]");
            await settle();
            ageUp = await firstVisible("[data-age-up]");
            if (ageUp) flowNotes.push("[data-age-up] appeared after tapping a roster slot");
          }
        }
        if (ageUp) {
          await press(ageUp, "[data-age-up]");
          await step(`${fa}-age-up`, [P("#submit-draft", "Start Season", "warn")]);
          // a user closes the player sheet before moving on
          if (await isShown("#detail-close")) {
            await tap("#detail-close");
            await settle();
          }
        } else flowNotes.push("no [data-age-up] button visible in free agency");
      }

      // keep the roster valid
      if (!(await page.locator("#submit-draft").first().isEnabled())) {
        const clear = await firstVisible("[data-clear-slot]");
        if (clear) await press(clear, "[data-clear-slot]");
        await settle();
        if (!(await page.locator("#submit-draft").first().isEnabled())) throw new Error(`Start Season disabled in free agency before season ${season + 1}`);
        flowNotes.push(`cleared a pending pick to re-enable Start Season before season ${season + 1}`);
      }
    }

    if (!reachedChampion) throw new Error(`No champion overlay after ${seasonsPlayed} seasons (handicap not applied?)`);

    // ------------------------------------------------------------ champion
    await step("champion", [P("#champ-close", "Champion close / view standings")]);
    // scroll the champion overlay (or page) to its end
    await page.evaluate(() => {
      const btn = document.querySelector("#champ-close");
      let scrolled = false;
      for (let n = btn?.parentElement ?? null; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (/(auto|scroll|overlay)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1) {
          n.scrollTop = n.scrollHeight;
          scrolled = true;
          break;
        }
      }
      // also any scroller inside the overlay (timeline)
      const overlay = btn?.closest('[class*="overlay"],[role="dialog"]') ?? document.body;
      overlay.querySelectorAll("*").forEach((el) => {
        const cs = getComputedStyle(el);
        if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1) {
          el.scrollTop = el.scrollHeight;
          scrolled = true;
        }
      });
      if (!scrolled) window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await step("champion-scrolled", [P("#champ-close", "Champion close / view standings")]);
    if (await isShown("#tl-roster-toggle")) {
      await tap("#tl-roster-toggle");
      await step("champion-rosters", [P("#champ-close", "Champion close / view standings")]);
    } else flowNotes.push("#tl-roster-toggle not visible on the champion screen");
    await tap("#champ-close");
    await settle();
    if (await isShown("#close-result")) {
      // the last season's result card is still pending behind the champion screen
      await step("final-result", [P("#close-result", "Season result continue")]);
      await tap("#close-result");
      await settle();
    }
    await step("final");
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    flowError = msg.split("\n")[0].slice(0, 500);
    flowNotes.push(`flow error detail: ${msg.replace(/\u001b\[[0-9;]*m/g, "").slice(0, 1500)}`);
    await page.screenshot({ path: path.join(devDir, "99-flow-error.png") }).catch(() => {});
  } finally {
    writeResult();
  }

  // The UX verdict lives in the report. The test itself fails only if the flow couldn't be completed
  // (or, with STRICT=1, if any step failed a UX check).
  expect(flowError, `flow broke on ${deviceId}`).toBeNull();
  if (process.env.STRICT === "1") {
    const failed = steps.filter((s) => s.status === "fail").map((s) => s.name);
    expect(failed, `UX checks failed on ${deviceId}`).toEqual([]);
  }
});
