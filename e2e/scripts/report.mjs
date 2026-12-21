// Merges <OUT_DIR>/<device>/steps.json into report.json + summary.md + index.html, and renders contact sheets
// (<device>/contact.png and matrix.png) with Playwright's Chromium.
// Exit code: 0 all pass/warn, 1 some UX check failed, 2 some device's flow broke.
import fs from "fs";
import path from "path";
import { chromium } from "@playwright/test";

const OUT = path.resolve(process.env.OUT_DIR || new URL("../out", import.meta.url).pathname);
const MATRIX_STEPS = [
  "difficulty", "help-first-visit", "draft-start", "draft-first-selected", "draft-full", "help-p2", "sim-progress",
  "season1-result", "season1-standings", "season1-team-popup", "fa2", "fa2-compare", "champion", "champion-scrolled", "final",
];

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmtDur = (ms) => `${Math.floor(ms / 60000)}m${String(Math.round((ms % 60000) / 1000)).padStart(2, "0")}s`;

const devices = fs.existsSync(OUT)
  ? fs.readdirSync(OUT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(OUT, d.name, "steps.json")))
      .map((d) => JSON.parse(fs.readFileSync(path.join(OUT, d.name, "steps.json"), "utf8")))
  : [];
const order = ["phone", "phone-landscape", "tablet", "desktop"];
devices.sort((a, b) => order.indexOf(a.klass) - order.indexOf(b.klass) || a.viewport.width - b.viewport.width || a.device.localeCompare(b.device));

if (!devices.length) {
  console.error(`no results under ${OUT}`);
  process.exit(2);
}

// ------------------------------------------------------------------ report.json
const checkTotals = {};
for (const d of devices) {
  d.counts = { pass: 0, warn: 0, fail: 0 };
  for (const s of d.steps) {
    d.counts[s.status]++;
    for (const f of s.findings) {
      if (f.severity === "info") continue;
      const k = `${f.check}:${f.severity}`;
      checkTotals[k] ??= { check: f.check, severity: f.severity, steps: 0, devices: new Set() };
      checkTotals[k].steps++;
      checkTotals[k].devices.add(d.device);
    }
  }
}
const report = {
  generatedAt: new Date().toISOString(),
  baseURL: devices[0].baseURL,
  seed: devices[0].seed,
  totals: Object.values(checkTotals).map((c) => ({ ...c, devices: [...c.devices] })),
  devices,
};
fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));

// ------------------------------------------------------------------ summary.md
const L = [];
L.push(`# Ball Knowledge UX run`, ``);
L.push(`Generated ${report.generatedAt} against \`${report.baseURL}\` (seed ${report.seed}).`, ``);
if (devices.some((d) => (d.flowNotes ?? []).some((n) => n.startsWith("DIAGNOSTIC")))) L.push(`**DIAGNOSTIC RUN**: meta viewport was forced to width=device-width (FORCE_DEVICE_WIDTH=1); this is not what users get.`, ``);
L.push(`Verdicts per step: FAIL = a user would be blocked or the page is broken (zoomed out, sideways scroll, unreachable/covered control, primary action off screen, modal taller than the screen, console error). WARN = touch targets < 32px or text < 11px (effective, after zoom).`, ``);
L.push(`| Device | Browser | Viewport | Flow | Steps pass/warn/fail | Runtime | Verdict | Run at |`);
L.push(`|---|---|---|---|---|---|---|---|`);
for (const d of devices) {
  const flow = d.flowError ? `BROKE: ${d.flowError.slice(0, 80)}` : d.reachedChampion ? `champion in ${d.seasonsPlayed} seasons` : `${d.seasonsPlayed} seasons`;
  L.push(`| ${d.device} | ${d.browser} | ${d.viewport.width}x${d.viewport.height} | ${esc(flow)} | ${d.counts.pass}/${d.counts.warn}/${d.counts.fail} | ${fmtDur(d.durationMs)} | **${d.status.toUpperCase()}** | ${d.startedAt.slice(0, 16).replace("T", " ")} |`);
}
L.push(``, `## Failing checks across devices`, ``);
const tot = report.totals.filter((t) => t.severity === "fail").sort((a, b) => b.steps - a.steps);
if (!tot.length) L.push(`None.`);
for (const t of tot) L.push(`- **${t.check}**: ${t.steps} step(s) on ${t.devices.length} device(s): ${t.devices.join(", ")}`);
L.push(``, `## Per device`, ``);
for (const d of devices) {
  L.push(`### ${d.device} (${d.label}) - ${d.status.toUpperCase()}`, ``);
  if (d.flowError) L.push(`- Flow error: ${d.flowError} (see \`${d.device}/99-flow-error.png\`)`);
  if (d.flowNotes?.length) L.push(`- Notes: ${d.flowNotes.join("; ")}`);
  const m = d.steps[0]?.metrics ?? {};
  L.push(`- First screen: layout width ${m.clientWidth}px vs device ${m.expectedWidth}px, visual scale ${m.visualScale}, meta viewport ${m.metaViewport === null ? "missing" : `"${m.metaViewport}"`}`);
  // group fail findings by check, list steps + first message
  const byCheck = new Map();
  for (const s of d.steps) for (const f of s.findings) {
    if (f.severity !== "fail") continue;
    const e = byCheck.get(f.check) ?? { steps: [], first: f };
    e.steps.push(s.name);
    byCheck.set(f.check, e);
  }
  for (const [check, e] of byCheck) {
    L.push(`- FAIL **${check}** at ${e.steps.length} step(s) (${e.steps.join(", ")}): ${e.first.message}`);
    for (const it of (e.first.items ?? []).slice(0, 4)) L.push(`  - ${it}`);
  }
  const warns = new Map();
  for (const s of d.steps) for (const f of s.findings) if (f.severity === "warn") warns.set(f.check, (warns.get(f.check) ?? 0) + 1);
  for (const [check, n] of warns) L.push(`- WARN ${check} at ${n} step(s)`);
  // primary actions failing, per step (the "button below the screen" bug)
  const prim = d.steps.flatMap((s) => s.findings.filter((f) => f.check === "primary" && f.severity === "fail").map((f) => `${s.name}: ${f.message}`));
  if (prim.length) {
    L.push(`- Primary actions off screen:`);
    for (const p of prim.slice(0, 12)) L.push(`  - ${p}`);
  }
  L.push(`- Contact sheet: \`${d.device}/contact.png\``, ``);
}
fs.writeFileSync(path.join(OUT, "summary.md"), L.join("\n") + "\n");

// ------------------------------------------------------------------ HTML sheets
const css = `
  body{margin:0;padding:16px;background:#111;color:#eee;font:13px/1.35 system-ui,sans-serif}
  h1{font-size:20px;margin:0 0 4px} .sub{color:#aaa;margin-bottom:12px}
  .grid{display:flex;flex-wrap:wrap;gap:12px}
  .card{background:#1d1d1d;border-radius:8px;padding:8px;width:var(--w);border:3px solid #333}
  .card.fail{border-color:#d33}.card.warn{border-color:#d90}.card.pass{border-color:#3a3}
  .card img{display:block;width:100%;height:var(--h);object-fit:contain;object-position:top;background:#000}
  .name{font-weight:600;margin:6px 0 2px}.badge{float:right;font-size:11px;padding:1px 6px;border-radius:4px}
  .fail .badge{background:#d33}.warn .badge{background:#d90;color:#000}.pass .badge{background:#3a3}
  .msg{color:#f99;font-size:11px;margin-top:2px}.wmsg{color:#fc6;font-size:11px}
  table{border-collapse:collapse} td,th{padding:4px;vertical-align:top;border:1px solid #333}
  th{position:sticky;top:0;background:#111;font-size:11px} td.dev{font-weight:600;white-space:nowrap}
  td img{width:150px;height:200px;object-fit:contain;object-position:top;background:#000;display:block}
  td.fail{background:#4a1515}td.warn{background:#4a3a10}td.pass{background:#153a15}
`;
const shortFail = (s) =>
  s.findings.filter((f) => f.severity === "fail").map((f) => `${f.check}: ${f.message}`.slice(0, 150));

const deviceHtml = (d) => {
  const portrait = d.viewport.height > d.viewport.width;
  const w = portrait ? 230 : 360;
  const h = Math.round(w * (d.viewport.height / d.viewport.width));
  const cards = d.steps.map((s) => `
    <div class="card ${s.status}">
      <img src="${esc(s.file)}">
      <div class="name">${String(s.n).padStart(2, "0")} ${esc(s.name)} <span class="badge">${s.status.toUpperCase()}</span></div>
      ${shortFail(s).slice(0, 4).map((m) => `<div class="msg">${esc(m)}</div>`).join("")}
      ${s.findings.filter((f) => f.severity === "warn").map((f) => `<div class="wmsg">${esc(f.check)}: ${esc(f.message.slice(0, 90))}</div>`).join("")}
    </div>`).join("");
  const err = d.flowError ? `<div class="card fail"><img src="99-flow-error.png"><div class="name">flow error</div><div class="msg">${esc(d.flowError)}</div></div>` : "";
  return `<!doctype html><meta charset="utf-8"><style>${css}</style><body style="--w:${w}px;--h:${h}px">
    <h1>${esc(d.device)} - ${esc(d.label)} - ${d.status.toUpperCase()}</h1>
    <div class="sub">${d.browser}, ${d.viewport.width}x${d.viewport.height}, mobile=${d.isMobile}, touch=${d.hasTouch}, ${fmtDur(d.durationMs)}, ${d.reachedChampion ? `champion in ${d.seasonsPlayed} seasons` : `${d.seasonsPlayed} seasons`}. ${esc((d.flowNotes ?? []).join("; "))}</div>
    <div class="grid">${cards}${err}</div></body>`;
};

const matrixHtml = () => {
  const head = MATRIX_STEPS.map((s) => `<th>${esc(s)}</th>`).join("");
  const rows = devices.map((d) => {
    const cells = MATRIX_STEPS.map((name) => {
      const s = d.steps.find((x) => x.name === name);
      if (!s) return `<td></td>`;
      const fails = [...new Set(s.findings.filter((f) => f.severity === "fail").map((f) => f.check))].join(", ");
      return `<td class="${s.status}"><img src="${esc(d.device)}/${esc(s.file)}"><div class="msg">${esc(fails)}</div></td>`;
    }).join("");
    return `<tr><td class="dev">${esc(d.device)}<br>${d.viewport.width}x${d.viewport.height}<br>${d.status.toUpperCase()}<br>${fmtDur(d.durationMs)}</td>${cells}</tr>`;
  }).join("");
  return `<!doctype html><meta charset="utf-8"><style>${css}</style><body>
    <h1>Ball Knowledge UX matrix</h1><div class="sub">${esc(report.generatedAt)} ${esc(report.baseURL)}; cell colour = step verdict, text = failing checks</div>
    <table><tr><th>device</th>${head}</tr>${rows}</table></body>`;
};

const indexHtml = () => `<!doctype html><meta charset="utf-8"><style>${css}</style><body>
  <h1>Ball Knowledge UX run</h1><div class="sub">${esc(report.generatedAt)} ${esc(report.baseURL)}</div>
  <p><a style="color:#9cf" href="matrix.html">matrix</a> | <a style="color:#9cf" href="summary.md">summary.md</a> | <a style="color:#9cf" href="report.json">report.json</a></p>
  <ul>${devices.map((d) => `<li><a style="color:#9cf" href="${esc(d.device)}/contact.html">${esc(d.device)}</a> ${d.status.toUpperCase()} (${d.counts.pass}/${d.counts.warn}/${d.counts.fail})</li>`).join("")}</ul></body>`;

for (const d of devices) fs.writeFileSync(path.join(OUT, d.device, "contact.html"), deviceHtml(d));
fs.writeFileSync(path.join(OUT, "matrix.html"), matrixHtml());
fs.writeFileSync(path.join(OUT, "index.html"), indexHtml());

if (process.env.NO_SHEETS !== "1") {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const shoot = async (html, png) => {
    await page.goto("file://" + html);
    await page.waitForLoadState("load");
    await page.screenshot({ path: png, fullPage: true });
  };
  for (const d of devices) await shoot(path.join(OUT, d.device, "contact.html"), path.join(OUT, d.device, "contact.png"));
  await shoot(path.join(OUT, "matrix.html"), path.join(OUT, "matrix.png"));
  await browser.close();
}

console.log(fs.readFileSync(path.join(OUT, "summary.md"), "utf8").split("\n## Per device")[0]);
const broke = devices.some((d) => d.flowError);
const failed = devices.some((d) => d.status === "fail");
process.exit(broke ? 2 : failed ? 1 : 0);
