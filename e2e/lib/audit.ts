/**
 * In-page UX audit. `auditPage` is serialized and run in the browser via page.evaluate, so it must be
 * fully self-contained (no imports, no closures over module scope).
 *
 * Judges the screen like a user would:
 *  - viewport:      layout viewport == device width and visualViewport.scale ~ 1 (catches <meta viewport width=1200>)
 *  - overflow-x:    no horizontal page scroll
 *  - reachable:     every visible interactive element can be fully revealed by scrolling the page or a scroll
 *                   container; not clipped by overflow:hidden, not stranded outside a position:fixed box
 *  - primary:       the step's main action is fully inside the visible viewport right now, without scrolling,
 *                   and not covered by something else
 *  - modal:         an open modal's panel fits the viewport (scrolls internally if it has to)
 *  - covered:       elementFromPoint at the centre of each on-screen target hits that target
 *  - touch-target:  (touch devices) targets < 32x32 effective CSS px -> WARN
 *  - font-size:     (touch devices) text < 11 effective CSS px -> WARN (player names the app fitted, marked
 *                   data-fitted, may go down to 10px, 9px on screens narrower than 360px)
 *  - text-clipped:  text cut off: ellipsis/line-clamp truncation, text overflowing an overflow:hidden/clip box, a
 *                   text line outside its clipping ancestor or the viewport (when no scrollable ancestor), or a
 *                   label sticking out of its own control (button, link, chip, badge), or a word broken across
 *                   lines (soft hyphen, break-anywhere) -> FAIL
 *  - grid-align (FAIL): in the free-agency pool each cell's first line (season · OVR) is one line, and the first
 *                   lines of a cost row line up within 2px
 *  - needless-scroll (FAIL): a scroll container (or the page) that overflows by only 1..64px without hiding >= 16px of a
 *                   control or table/data cell, or whose hidden overflow is only filler (non-interactive text with no repeated data
 *                   items like grid cells/rows/tiles) -> WARN
 * "Effective" sizes multiply by visualViewport.scale, so a zoomed-out page reports what the finger/eye gets.
 */

export interface PrimarySpec {
  selector: string;
  label: string;
  /** "fail": must be fully on screen without scrolling. "warn": should be. */
  severity: "fail" | "warn";
}

export interface AuditOptions {
  expectedWidth: number;
  touch: boolean;
  primary: PrimarySpec[];
  minTarget: number;
  minFont: number;
}

export interface Finding {
  check: string;
  severity: "fail" | "warn" | "info";
  message: string;
  items?: string[];
}

export interface AuditResult {
  metrics: Record<string, number | string | boolean | null>;
  findings: Finding[];
  targetsChecked: number;
  scope: string;
}

export function auditPage(opts: AuditOptions): AuditResult {
  const findings: Finding[] = [];
  const de = document.documentElement;
  const vv = window.visualViewport;
  const scale = vv ? vv.scale : 1;
  const view = vv
    ? { l: vv.offsetLeft, t: vv.offsetTop, r: vv.offsetLeft + vv.width, b: vv.offsetTop + vv.height }
    : { l: 0, t: 0, r: de.clientWidth, b: window.innerHeight };
  const viewW = view.r - view.l;
  const viewH = view.b - view.t;
  const MAX_ITEMS = 25;

  const desc = (el: Element | null): string => {
    if (!el) return "(null)";
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const cls = (el.getAttribute("class") || "").trim().split(/\s+/).filter(Boolean).slice(0, 2);
    if (cls.length) s += "." + cls.join(".");
    for (const a of Array.from(el.attributes)) {
      if (a.name.startsWith("data-") && a.name !== "data-open") {
        s += `[${a.name}="${a.value.slice(0, 24)}"]`;
        break;
      }
    }
    const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 28);
    if (text) s += ` "${text}"`;
    return s;
  };
  const rectOf = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
  };
  const fmt = (r: { l: number; t: number; r: number; b: number }) =>
    `[x ${Math.round(r.l)}..${Math.round(r.r)}, y ${Math.round(r.t)}..${Math.round(r.b)}]`;
  const isVisible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width < 0.5 || r.height < 0.5) return false;
    const anyEl = el as any;
    if (typeof anyEl.checkVisibility === "function") {
      return anyEl.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
    }
    for (let n: Element | null = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    }
    return true;
  };
  const inert = (el: Element) => !!el.closest('[inert],[aria-hidden="true"]');
  const scrollableOverflow = (v: string) => v === "auto" || v === "scroll" || v === "overlay";

  // ---------------------------------------------------------------- viewport
  const meta = document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? null;
  const metrics: AuditResult["metrics"] = {
    expectedWidth: opts.expectedWidth,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    clientWidth: de.clientWidth,
    clientHeight: de.clientHeight,
    scrollWidth: de.scrollWidth,
    scrollHeight: de.scrollHeight,
    scrollY: Math.round(window.scrollY),
    visualScale: Math.round(scale * 1000) / 1000,
    visualWidth: Math.round(viewW),
    visualHeight: Math.round(viewH),
    metaViewport: meta,
  };
  if (de.clientWidth > opts.expectedWidth + 2 || de.clientWidth < opts.expectedWidth - 20 || Math.abs(scale - 1) > 0.02) {
    findings.push({
      check: "viewport",
      severity: "fail",
      message:
        `Layout viewport is ${de.clientWidth}px wide on a ${opts.expectedWidth}px screen, visual scale ${scale.toFixed(2)}` +
        ` (meta viewport: ${meta === null ? "missing" : `"${meta}"`}) -> page is rendered zoomed to ${Math.round(scale * 100)}%, everything is tiny.`,
    });
  }

  // ---------------------------------------------------------------- horizontal overflow
  const W = de.clientWidth;
  const H = window.innerHeight;
  const docSW = Math.max(de.scrollWidth, document.body ? document.body.scrollWidth : 0);
  if (docSW > W + 1) {
    const culprits: string[] = [];
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      if (culprits.length >= 8) break;
      const r = el.getBoundingClientRect();
      if (r.right + window.scrollX <= W + 1 || r.width < 1) continue;
      // only report the outermost offender that isn't itself clipped by a scroller/hidden ancestor
      let clipped = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (getComputedStyle(p).overflowX !== "visible") { clipped = true; break; }
        const pr = p.getBoundingClientRect();
        if (pr.right + window.scrollX > W + 1) { clipped = true; break; } // parent already counted
      }
      if (!clipped) culprits.push(`${desc(el)} right edge at ${Math.round(r.right + window.scrollX)}px`);
    }
    findings.push({
      check: "overflow-x",
      severity: "fail",
      message: `Page scrolls sideways: content is ${docSW}px wide in a ${W}px viewport.`,
      items: culprits,
    });
  }

  // ---------------------------------------------------------------- modal scope
  const fixedCovering: Element[] = [];
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    const cs = getComputedStyle(el);
    if (cs.position !== "fixed") continue;
    if (!isVisible(el)) continue;
    const r = rectOf(el);
    const ix = Math.max(0, Math.min(r.r, view.r) - Math.max(r.l, view.l));
    const iy = Math.max(0, Math.min(r.b, view.b) - Math.max(r.t, view.t));
    if (ix * iy >= 0.85 * viewW * viewH) fixedCovering.push(el);
  }
  let modal: Element | null = null;
  if (fixedCovering.length) {
    const hit = document.elementFromPoint((view.l + view.r) / 2, (view.t + view.b) / 2);
    for (let n: Element | null = hit; n; n = n.parentElement) {
      if (fixedCovering.includes(n)) { modal = n; break; }
    }
    if (!modal) modal = fixedCovering[fixedCovering.length - 1];
    // A fixed full-screen app shell that contains everything is not a modal.
    if (modal.contains(document.querySelector("#app")) || modal === document.querySelector("#app")) modal = null;
  }
  const scopeRoot: Element = modal ?? document.body;
  const scope = modal ? `modal ${desc(modal).slice(0, 60)}` : "page";

  // ---------------------------------------------------------------- targets
  const TARGET_SEL =
    'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [data-select-player], [data-slot-click], [data-team], [tabindex]:not([tabindex="-1"])';
  const targets = Array.from(scopeRoot.querySelectorAll(TARGET_SEL)).filter((el) => isVisible(el) && !inert(el));

  const html = getComputedStyle(de);
  const body = getComputedStyle(document.body);
  const hiddenY = (v: string) => v === "hidden" || v === "clip";
  const pageScrollsY = !(hiddenY(html.overflowY) || (html.overflowY === "visible" && hiddenY(body.overflowY)));

  type Reach = { ok: true } | { ok: false; reason: string } | { collapsed: true };
  const reach = (el: Element): Reach => {
    let r = rectOf(el);
    let fixedCtx = false;
    for (let n: Element | null = el; n && n !== document.body && n !== de; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (n !== el && (cs.overflowX !== "visible" || cs.overflowY !== "visible")) {
        const ar = n.getBoundingClientRect();
        if (n.clientWidth === 0 || n.clientHeight === 0) return { collapsed: true };
        const inner = {
          l: ar.left + n.clientLeft,
          t: ar.top + n.clientTop,
          r: ar.left + n.clientLeft + n.clientWidth,
          b: ar.top + n.clientTop + n.clientHeight,
        };
        // x axis
        if (r.l < inner.l - 1 || r.r > inner.r + 1) {
          if (!(scrollableOverflow(cs.overflowX) && n.scrollWidth > n.clientWidth + 1)) {
            return { ok: false, reason: `clipped horizontally by ${desc(n).slice(0, 60)} (overflow-x:${cs.overflowX}) at ${fmt(r)} vs box ${fmt(inner)}` };
          }
          const relL = r.l - inner.l + n.scrollLeft;
          const relR = r.r - inner.l + n.scrollLeft;
          if (relL < -1 || relR > n.scrollWidth + 1) return { ok: false, reason: `outside the scroll range of ${desc(n).slice(0, 60)}` };
          r = { ...r, l: inner.l, r: inner.l + Math.min(r.w, n.clientWidth) };
        }
        // y axis
        if (r.t < inner.t - 1 || r.b > inner.b + 1) {
          if (!(scrollableOverflow(cs.overflowY) && n.scrollHeight > n.clientHeight + 1)) {
            return { ok: false, reason: `clipped vertically by ${desc(n).slice(0, 60)} (overflow-y:${cs.overflowY}) at ${fmt(r)} vs box ${fmt(inner)}` };
          }
          const relT = r.t - inner.t + n.scrollTop;
          const relB = r.b - inner.t + n.scrollTop;
          if (relT < -1 || relB > n.scrollHeight + 1) return { ok: false, reason: `outside the scroll range of ${desc(n).slice(0, 60)}` };
          r = { ...r, t: inner.t, b: inner.t + Math.min(r.h, n.clientHeight) };
        }
      }
      if (cs.position === "fixed") { fixedCtx = true; break; }
    }
    if (fixedCtx) {
      if (r.l < -1 || r.t < -1 || r.r > W + 1 || r.b > H + 1) {
        return { ok: false, reason: `outside the viewport inside a position:fixed box (no way to scroll to it) at ${fmt(r)}, viewport ${W}x${H}` };
      }
      return { ok: true };
    }
    const absL = r.l + window.scrollX;
    const absT = r.t + window.scrollY;
    const absR = r.r + window.scrollX;
    const absB = r.b + window.scrollY;
    if (absL < -1 || absT < -1) return { ok: false, reason: `positioned above/left of the page origin at ${fmt(r)}` };
    if (absR > W + 1) return { ok: false, reason: `needs horizontal page scrolling (right edge ${Math.round(absR)}px > ${W}px)` };
    if (!pageScrollsY && absB > H + 1) return { ok: false, reason: `below the fold but page scrolling is disabled (overflow hidden on html/body)` };
    return { ok: true };
  };

  /** The part of el actually showing right now: its rect clipped by every overflow ancestor and the visual viewport. */
  const shownRect = (el: Element) => {
    const r0 = rectOf(el);
    let r = { l: r0.l, t: r0.t, r: r0.r, b: r0.b };
    for (let n: Element | null = el.parentElement; n && n !== document.body && n !== de; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
        const ar = n.getBoundingClientRect();
        const il = ar.left + n.clientLeft;
        const it = ar.top + n.clientTop;
        if (cs.overflowX !== "visible") r = { ...r, l: Math.max(r.l, il), r: Math.min(r.r, il + n.clientWidth) };
        if (cs.overflowY !== "visible") r = { ...r, t: Math.max(r.t, it), b: Math.min(r.b, it + n.clientHeight) };
      }
      if (cs.position === "fixed") break;
    }
    r = { l: Math.max(r.l, view.l), t: Math.max(r.t, view.t), r: Math.min(r.r, view.r), b: Math.min(r.b, view.b) };
    const w = Math.max(0, r.r - r.l);
    const h = Math.max(0, r.b - r.t);
    return { ...r, w, h, full: w >= r0.w - 1 && h >= r0.h - 1, frac: r0.w * r0.h > 0 ? (w * h) / (r0.w * r0.h) : 0 };
  };

  const unreachable: string[] = [];
  const small: string[] = [];
  const covered: string[] = [];
  for (const el of targets) {
    const res = reach(el);
    if ("collapsed" in res) continue;
    if (!res.ok) unreachable.push(`${desc(el)}: ${res.reason}`);

    const r = rectOf(el);
    if (opts.touch) {
      const ew = r.w * scale;
      const eh = r.h * scale;
      if (ew < opts.minTarget || eh < opts.minTarget) small.push(`${desc(el)} ${ew.toFixed(0)}x${eh.toFixed(0)}`);
    }
    // Only judge overlap for targets that are mostly showing (not half scrolled out of their container).
    const sr = shownRect(el);
    const cx = (sr.l + sr.r) / 2;
    const cy = (sr.t + sr.b) / 2;
    if (sr.frac >= 0.6 && cx >= 0 && cy >= 0 && cx <= W && cy <= H) {
      const hit = document.elementFromPoint(cx, cy);
      if (hit && !(hit === el || el.contains(hit) || hit.contains(el))) {
        covered.push(`${desc(el)} covered by ${desc(hit).slice(0, 60)}`);
      }
    }
  }
  if (unreachable.length) {
    findings.push({ check: "reachable", severity: "fail", message: `${unreachable.length} interactive element(s) can't be reached/fully shown by scrolling.`, items: unreachable.slice(0, MAX_ITEMS) });
  }
  if (covered.length) {
    findings.push({ check: "covered", severity: "fail", message: `${covered.length} on-screen target(s) are covered by another element at their centre.`, items: covered.slice(0, MAX_ITEMS) });
  }
  if (small.length) {
    findings.push({ check: "touch-target", severity: "warn", message: `${small.length} touch target(s) smaller than ${opts.minTarget}x${opts.minTarget} effective CSS px.`, items: small.slice(0, MAX_ITEMS) });
  }

  // ---------------------------------------------------------------- primary actions
  for (const p of opts.primary) {
    const els = Array.from(document.querySelectorAll(p.selector)).filter((e) => isVisible(e) && !inert(e));
    if (!els.length) {
      findings.push({ check: "primary", severity: p.severity, message: `${p.label} (${p.selector}) is not visible on this screen at all.` });
      continue;
    }
    let best: string | null = null;
    let ok = false;
    for (const el of els) {
      const r = rectOf(el);
      const inside = r.l >= view.l - 1 && r.t >= view.t - 1 && r.r <= view.r + 1 && r.b <= view.b + 1;
      const sr = shownRect(el);
      if (inside && !sr.full) {
        best = best ?? `inside the viewport but cut off by a scroll/overflow container (${Math.round(sr.frac * 100)}% showing) at ${fmt(r)}`;
        continue;
      }
      if (!inside) {
        const parts: string[] = [];
        if (r.b > view.b + 1) parts.push(`${Math.round(r.b - view.b)}px below the bottom edge`);
        if (r.t < view.t - 1) parts.push(`${Math.round(view.t - r.t)}px above the top edge`);
        if (r.r > view.r + 1) parts.push(`${Math.round(r.r - view.r)}px past the right edge`);
        if (r.l < view.l - 1) parts.push(`${Math.round(view.l - r.l)}px past the left edge`);
        best = best ?? `at ${fmt(r)} in a ${Math.round(viewW)}x${Math.round(viewH)} viewport: ${parts.join(", ")}`;
        continue;
      }
      const hit = document.elementFromPoint((r.l + r.r) / 2, (r.t + r.b) / 2);
      if (hit && !(hit === el || el.contains(hit) || hit.contains(el))) {
        best = best ?? `on screen but covered by ${desc(hit).slice(0, 60)}`;
        continue;
      }
      ok = true;
      break;
    }
    if (!ok) {
      findings.push({ check: "primary", severity: p.severity, message: `${p.label} (${p.selector}) is not fully visible without scrolling: ${best}.` });
    } else {
      findings.push({ check: "primary", severity: "info", message: `${p.label} (${p.selector}) visible without scrolling.` });
    }
  }

  // ---------------------------------------------------------------- modal fit
  if (modal) {
    // The panel is the first descendant whose box differs from the backdrop's (wrappers the size of the backdrop
    // are skipped). A backdrop that scrolls a tall panel therefore reports the tall panel.
    let panel: Element = modal;
    const mr = rectOf(modal);
    const sameAsBackdrop = (r: { l: number; t: number; r: number; b: number }) =>
      Math.abs(r.l - mr.l) <= 2 && Math.abs(r.t - mr.t) <= 2 && Math.abs(r.r - mr.r) <= 2 && Math.abs(r.b - mr.b) <= 2;
    for (let i = 0; i < 8; i++) {
      if (!sameAsBackdrop(rectOf(panel))) break;
      const kids = Array.from(panel.children).filter(isVisible).sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return rb.width * rb.height - ra.width * ra.height;
      });
      if (!kids.length) break;
      panel = kids[0];
    }
    const pr = rectOf(panel);
    const fits = pr.l >= view.l - 1 && pr.t >= view.t - 1 && pr.r <= view.r + 1 && pr.b <= view.b + 1;
    if (!fits) {
      findings.push({
        check: "modal",
        severity: "fail",
        message: `Modal panel ${desc(panel).slice(0, 60)} is ${Math.round(pr.w)}x${Math.round(pr.h)} at ${fmt(pr)} and doesn't fit the ${Math.round(viewW)}x${Math.round(viewH)} viewport (it should scroll internally with header/actions pinned).`,
      });
    } else {
      findings.push({ check: "modal", severity: "info", message: `Modal panel fits the viewport (${Math.round(pr.w)}x${Math.round(pr.h)}).` });
    }
  }

  // ---------------------------------------------------------------- clipped text
  {
    const clipped: string[] = [];
    const clips = (v: string) => v === "hidden" || v === "clip";
    const seenEl = new Set<Element>();
    const walker = document.createTreeWalker(scopeRoot, NodeFilter.SHOW_TEXT);
    let tn: Node | null;
    while ((tn = walker.nextNode())) {
      const text = (tn.textContent || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const el = tn.parentElement;
      if (!el || el.closest("script,style,noscript,svg,title")) continue;
      if (!isVisible(el) || inert(el)) continue;
      const er = el.getBoundingClientRect();
      if (er.width <= 1.5 || er.height <= 1.5) continue; // visually-hidden (sr-only) text
      const cs = getComputedStyle(el);
      const where = `${desc(el).split(" ")[0]} "${text.slice(0, 40)}"`;
      let reason = "";
      if (!seenEl.has(el)) {
        seenEl.add(el);
        const lineClamp = (cs as any).webkitLineClamp || cs.getPropertyValue("-webkit-line-clamp");
        if (lineClamp && lineClamp !== "none" && el.scrollHeight > el.clientHeight + 1) reason = `line-clamp ${lineClamp} hides lines (${el.scrollHeight}>${el.clientHeight}px)`;
        else if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) reason = `ellipsis truncation (${el.scrollWidth}>${el.clientWidth}px)`;
        else if (clips(cs.overflowX) && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) reason = `overflows its overflow:${cs.overflowX} box horizontally (${el.scrollWidth}>${el.clientWidth}px)`;
        else if (clips(cs.overflowY) && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1) reason = `overflows its overflow:${cs.overflowY} box vertically (${el.scrollHeight}>${el.clientHeight}px)`;
      }
      if (!reason) {
        // Each rendered line of the text must lie inside its nearest clipping ancestor (or the viewport).
        const range = document.createRange();
        range.selectNodeContents(tn);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
        let box: { l: number; t: number; r: number; b: number; who: string } | null = null;
        let scrollable = false;
        for (let a: Element | null = el; a && a !== document.documentElement; a = a.parentElement) {
          const acs = getComputedStyle(a);
          if (scrollableOverflow(acs.overflowX) || scrollableOverflow(acs.overflowY)) { scrollable = true; break; }
          if (clips(acs.overflowX) || clips(acs.overflowY)) {
            const ar = a.getBoundingClientRect();
            box = {
              l: clips(acs.overflowX) ? ar.left + a.clientLeft : -Infinity,
              r: clips(acs.overflowX) ? ar.left + a.clientLeft + a.clientWidth : Infinity,
              t: clips(acs.overflowY) ? ar.top + a.clientTop : -Infinity,
              b: clips(acs.overflowY) ? ar.top + a.clientTop + a.clientHeight : Infinity,
              who: desc(a).split(" ")[0],
            };
            break;
          }
          if (acs.position === "fixed") break;
        }
        for (const r of rects) {
          // Glyph boxes (font ascent+descent) are taller than a tight line-height, so vertically a line only counts as
          // cut when more than a quarter of it is outside; horizontally 1px.
          const ty = Math.max(1, r.height * 0.25);
          if (box && (r.left < box.l - 1 || r.right > box.r + 1 || r.top < box.t - ty || r.bottom > box.b + ty)) {
            reason = `text line ${fmt({ l: r.left, t: r.top, r: r.right, b: r.bottom })} is clipped by ${box.who}`;
            break;
          }
          if (!box && !scrollable && (r.left < view.l - 1 || r.right > view.r + 1 || r.top < view.t - ty || r.bottom > view.b + ty)) {
            reason = `text line ${fmt({ l: r.left, t: r.top, r: r.right, b: r.bottom })} is outside the viewport`;
            break;
          }
        }
      }
      if (!reason) {
        // Text must also stay inside its own control box (a button label wider than the button sticks out even
        // when nothing clips it).
        const ctl = el.closest('button, a, [role="button"], .chip, .badge, .age-badge, .flag');
        if (ctl && isVisible(ctl)) {
          const cr = ctl.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(tn);
          for (const r of Array.from(range.getClientRects())) {
            if (r.width < 0.5) continue;
            const ty = Math.max(1, r.height * 0.25);
            if (r.left < cr.left - 1 || r.right > cr.right + 1 || r.top < cr.top - ty || r.bottom > cr.bottom + ty) {
              reason = `text line ${fmt({ l: r.left, t: r.top, r: r.right, b: r.bottom })} sticks out of its control ${desc(ctl).split(" ")[0]} ${fmt({ l: cr.left, t: cr.top, r: cr.right, b: cr.bottom })}`;
              break;
            }
          }
        }
      }
      if (!reason) {
        // A word must never be split across lines (soft hyphen / overflow-wrap:anywhere / break-all).
        // Real break opportunities are spaces and real hyphens, so split on those and check each piece.
        const raw = tn.textContent || "";
        if (raw.includes("\u00AD")) reason = "contains a soft hyphen (word may be broken mid-word)";
        else {
          const re = /[^\s-]+-?/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(raw)) && !reason) {
            if (m[0].replace(/-$/, "").length < 2) continue;
            const wr = document.createRange();
            wr.setStart(tn, m.index);
            wr.setEnd(tn, m.index + m[0].length);
            const tops = new Set(Array.from(wr.getClientRects()).filter((r) => r.width > 0.5).map((r) => Math.round(r.top)));
            if (tops.size > 1) reason = `word "${m[0]}" is broken across ${tops.size} lines`;
          }
        }
      }
      if (reason) clipped.push(`${where}: ${reason}`);
    }
    if (clipped.length) {
      findings.push({ check: "text-clipped", severity: "fail", message: `${clipped.length} text element(s) are cut off.`, items: clipped.slice(0, MAX_ITEMS) });
    }
  }

  // ---------------------------------------------------------------- pool grid alignment (app-specific)
  {
    // In the free-agency pool every cell's first line (season · OVR) must be a single line, and within one cost row
    // those first lines must line up (top within 2px).
    const problems: string[] = [];
    const cells = Array.from(document.querySelectorAll<HTMLElement>("[data-select-player][data-cost]")).filter(
      (c) => isVisible(c) && !inert(c),
    );
    const rows = new Map<string, { cell: HTMLElement; top: number }[]>();
    for (const cell of cells) {
      const meta = cell.firstElementChild as HTMLElement | null;
      if (!meta || !isVisible(meta)) continue;
      const mr = meta.getBoundingClientRect();
      // Count rendered text lines: distinct vertical bands of the text's line boxes.
      const range = document.createRange();
      range.selectNodeContents(meta);
      const bands: number[] = [];
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 0.5 || r.height < 0.5) continue;
        const mid = (r.top + r.bottom) / 2;
        if (!bands.some((b) => Math.abs(b - mid) < r.height * 0.6)) bands.push(mid);
      }
      if (bands.length > 1) problems.push(`${desc(cell).slice(0, 70)}: first line "${(meta.textContent || "").replace(/\s+/g, " ").trim()}" wraps onto ${bands.length} lines`);
      const key = cell.dataset.cost ?? "";
      const list = rows.get(key) ?? [];
      list.push({ cell, top: mr.top });
      rows.set(key, list);
    }
    for (const [cost, list] of rows) {
      if (list.length < 2) continue;
      const tops = list.map((x) => x.top);
      const spread = Math.max(...tops) - Math.min(...tops);
      if (spread > 2) problems.push(`row $${cost}: first lines of the cells are not aligned (tops differ by ${Math.round(spread)}px)`);
    }
    if (problems.length) {
      findings.push({ check: "grid-align", severity: "fail", message: `${problems.length} pool grid alignment problem(s).`, items: problems.slice(0, MAX_ITEMS) });
    }
  }

  // ---------------------------------------------------------------- needless scroll
  {
    const SMALL = 64;
    const INTERACTIVE =
      'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [data-select-player], [data-slot-click], [data-team], [tabindex]:not([tabindex="-1"])';
    // "Data" = an element that is one of >= 4 same-tag/same-class siblings (grid cells, list rows, stat tiles),
    // or a table row. Anything else hidden past the fold that isn't interactive counts as filler text.
    const isData = (el: Element): boolean => {
      for (let n: Element | null = el; n; n = n.parentElement) {
        if (n.tagName === "TR" || n.tagName === "TD" || n.tagName === "TH") return true;
        const parent = n.parentElement;
        if (!parent) break;
        const key = `${n.tagName}.${n.getAttribute("class") || ""}`;
        const same = Array.from(parent.children).filter((c) => `${c.tagName}.${c.getAttribute("class") || ""}` === key).length;
        if (same >= 4) return true;
        if (n === el.ownerDocument.body) break;
      }
      return false;
    };
    const containers: { el: Element; isDoc: boolean }[] = [];
    const docScrollable =
      getComputedStyle(de).overflowY !== "hidden" && (!document.body || getComputedStyle(document.body).overflowY !== "hidden");
    if (docScrollable) containers.push({ el: de, isDoc: true });
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const cs = getComputedStyle(el);
      if (!scrollableOverflow(cs.overflowY) && !scrollableOverflow(cs.overflowX)) continue;
      if (!isVisible(el) || inert(el)) continue;
      containers.push({ el, isDoc: false });
    }
    const needless: string[] = [];
    for (const { el, isDoc } of containers) {
      const cs = getComputedStyle(el);
      const axes: ("y" | "x")[] = [];
      if (isDoc || scrollableOverflow(cs.overflowY)) axes.push("y");
      if (isDoc || scrollableOverflow(cs.overflowX)) axes.push("x");
      for (const axis of axes) {
        const over = axis === "y" ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
        if (over < 1) continue;
        const label = `${isDoc ? "document" : desc(el).slice(0, 70)} overflows ${axis} by ${over}px`;
        // What lies beyond the visible edge (at the current scroll position, measured to the end)?
        const box = isDoc ? { l: 0, t: 0, r: W, b: H } : (() => {
          const r = el.getBoundingClientRect();
          return { l: r.left + el.clientLeft, t: r.top + el.clientTop, r: r.left + el.clientLeft + el.clientWidth, b: r.top + el.clientTop + el.clientHeight };
        })();
        if (over <= SMALL) {
          // A small overflow is needless unless it actually hides part of a control or data cell (>= 16px of it), e.g. the
          // last row of a grid that genuinely doesn't fit a small phone. Padding, filler text or a 2px sliver
          // of a button don't justify a scrollbar.
          let hiddenOfControl = 0;
          const meaningful = Array.from(el.querySelectorAll(INTERACTIVE)).concat(
            Array.from(el.querySelectorAll("*")).filter(
              (d) => Array.from(d.childNodes).some((c) => c.nodeType === 3 && (c.textContent || "").trim()) && isData(d),
            ),
          );
          for (const t of meaningful) {
            const r = t.getBoundingClientRect();
            if (r.width < 0.5 || r.height < 0.5) continue;
            const h = axis === "y" ? Math.max(r.bottom - box.b, box.t - r.top, 0) : Math.max(r.right - box.r, box.l - r.left, 0);
            hiddenOfControl = Math.max(hiddenOfControl, Math.min(h, axis === "y" ? r.height : r.width));
          }
          if (hiddenOfControl < 16) needless.push(label);
          continue;
        }
        let hiddenInteractive = 0;
        let hiddenData = 0;
        let hiddenText = 0;
        for (const d of Array.from(el.querySelectorAll("*"))) {
          const r = d.getBoundingClientRect();
          if (r.width < 0.5 || r.height < 0.5) continue;
          const past = axis === "y" ? r.bottom > box.b + 1 || r.top < box.t - 1 : r.right > box.r + 1 || r.left < box.l - 1;
          if (!past) continue;
          if (d.matches(INTERACTIVE)) { hiddenInteractive++; continue; }
          const hasText = Array.from(d.childNodes).some((c) => c.nodeType === 3 && (c.textContent || "").trim());
          if (!hasText) continue;
          if (isData(d)) hiddenData++;
          else hiddenText++;
        }
        if (!hiddenInteractive && !hiddenData && hiddenText) {
          needless.push(`${label}, and everything out of view is plain text (${hiddenText} text element(s), no controls or data)`);
        }
      }
    }
    if (needless.length) {
      findings.push({
        check: "needless-scroll",
        severity: "fail",
        message: `${needless.length} scroll container(s) scroll for (almost) nothing: needless scroll.`,
        items: needless.slice(0, MAX_ITEMS),
      });
    }
  }

  // ---------------------------------------------------------------- font size (touch)
  if (opts.touch) {
    const bySize = new Map<number, string[]>();
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(scopeRoot, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = (node.textContent || "").trim();
      if (!text) continue;
      const parent = node.parentElement;
      if (!parent || seen.has(parent)) continue;
      seen.add(parent);
      if (parent.closest("script,style,noscript")) continue;
      if (!isVisible(parent) || inert(parent)) continue;
      const fs = parseFloat(getComputedStyle(parent).fontSize) * scale;
      // Player names deliberately fitted by the app (data-fitted) may go down to 10px, 9px on screens < 360px.
      const fitted = !!parent.closest("[data-fitted]");
      const floor = fitted ? (window.innerWidth < 360 ? 9 : 10) : opts.minFont;
      if (fs < floor - 0.01) {
        const key = Math.round(fs * 10) / 10;
        const list = bySize.get(key) ?? [];
        if (list.length < 4) list.push(`"${text.slice(0, 30)}" (${desc(parent).split(" ")[0]})`);
        bySize.set(key, list);
        (bySize as any)[`n${key}`] = ((bySize as any)[`n${key}`] ?? 0) + 1;
      }
    }
    if (bySize.size) {
      const items = [...bySize.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([size, samples]) => `${size}px x${(bySize as any)[`n${size}`]}: ${samples.join(", ")}`);
      const total = [...bySize.keys()].reduce((t, k) => t + (bySize as any)[`n${k}`], 0);
      findings.push({ check: "font-size", severity: "warn", message: `${total} text element(s) render below ${opts.minFont} effective CSS px.`, items: items.slice(0, MAX_ITEMS) });
    }
  }

  return { metrics, findings, targetsChecked: targets.length, scope };
}
