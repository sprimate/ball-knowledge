import { esc, shortName } from "./format";

/**
 * Player names. Order of preference per element:
 *   1. the full name at the normal size,
 *   2. "F. Lastname" at the normal size,
 *   3. "F. Lastname" with the font stepped down until its longest word fits on one line
 *      (floor 10px, 9px on screens narrower than 360px).
 * Names only break at real spaces or real hyphens ("Gilgeous-|Alexander"), never inside a word.
 * In the pool grid and the roster row, a column whose name still can't fit at the floor gets exactly the width it
 * needs and the other columns' names are re-fitted to the space that is left, so nothing is cut and the grid never
 * gets wider than the screen.
 */
export function pname(fullName: string, cls: string, maxLines = 2): string {
  const short = shortName(fullName);
  return `<span class="pname ${cls}" data-full="${esc(fullName)}" data-short="${esc(short)}" data-lines="${maxLines}">${esc(fullName)}</span>`;
}

function lineCount(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
  return Math.round(el.getBoundingClientRect().height / lh);
}

function overflowPx(el: HTMLElement): number {
  return Math.max(0, el.scrollWidth - el.clientWidth);
}

/** Fit one name to its current box. Returns true if it fits without a word sticking out. */
function fitOne(el: HTMLElement, floor: number): boolean {
  const full = el.dataset.full ?? "";
  const short = el.dataset.short ?? full;
  const maxLines = Number(el.dataset.lines) || 2;
  el.style.fontSize = "";
  el.removeAttribute("data-fitted");
  const base = parseFloat(getComputedStyle(el).fontSize) || 13;
  const attempt = (text: string, px: number, needLines: boolean) => {
    el.textContent = text;
    el.style.fontSize = px === base ? "" : `${px}px`;
    return overflowPx(el) <= 0.5 && (!needLines || lineCount(el) <= maxLines);
  };
  if (attempt(full, base, true)) return true;
  if (attempt(short, base, true)) return true;
  for (let px = base - 0.5; px >= floor; px -= 0.5) {
    if (attempt(short, px, true)) {
      el.dataset.fitted = "1";
      return true;
    }
  }
  el.dataset.fitted = "1";
  return attempt(short, floor, false);
}

type GridSpec = { sel: string; item: string; key: (item: HTMLElement) => string; order: string[] };

const POS = ["PG", "SG", "SF", "PF", "C"];
const GRIDS: GridSpec[] = [
  { sel: ".pool", item: ".cell[data-pos]", key: (i) => i.dataset.pos ?? "", order: POS },
  { sel: ".slots", item: ".slot[data-slot-click]", key: (i) => i.dataset.slotClick ?? "", order: POS },
];

function fitGrid(grid: HTMLElement, spec: GridSpec, floor: number): void {
  const items = Array.from(grid.querySelectorAll<HTMLElement>(spec.item));
  const names = items
    .map((item) => ({ item, col: spec.order.indexOf(spec.key(item)), el: item.querySelector<HTMLElement>(".pname[data-full]") }))
    .filter((n): n is { item: HTMLElement; col: number; el: HTMLElement } => !!n.el && n.col >= 0);
  if (!names.length) return;

  grid.classList.add("is-measuring");
  const tracks = getComputedStyle(grid).gridTemplateColumns.split(" ");
  const prefix = tracks.slice(0, Math.max(0, tracks.length - spec.order.length));
  const singleColumn = tracks.length === 1; // roster as a vertical list: nothing to balance
  const need: number[] = spec.order.map(() => 0);

  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const n of names) {
      if (need[n.col] > 0 && pass > 0) continue; // already sized for its widest word
      if (!fitOne(n.el, floor) && !singleColumn) {
        const want = Math.ceil(n.item.getBoundingClientRect().width + overflowPx(n.el)) + 1;
        if (want > need[n.col]) { need[n.col] = want; changed = true; }
      }
    }
    if (!changed || singleColumn) break;
    // Give oversized columns exactly what they need, share the rest, and re-fit the other columns.
    grid.style.gridTemplateColumns = [...prefix, ...need.map((w) => (w > 0 ? `${w}px` : "minmax(0, 1fr)"))].join(" ");
    for (const n of names) if (need[n.col] > 0) fitOne(n.el, floor);
  }
  // Every column ended up fixed: hand any leftover space back as equal fractions so the grid fills its box exactly.
  const fixed = need.some((w) => w > 0) && !singleColumn;
  grid.style.gridTemplateColumns = fixed
    ? [...prefix, ...need.map((w) => (w > 0 ? `minmax(${w}px, 1fr)` : "minmax(0, 1fr)"))].join(" ")
    : "";
  grid.classList.remove("is-measuring");
}

/** Make every pool cell's season · OVR line fit on one line, compacting the whole grid by the same step. */
function fitPoolMeta(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>(".pool").forEach((pool) => {
    pool.classList.remove("meta-1", "meta-2", "meta-3");
    if (pool.getBoundingClientRect().width === 0) return;
    const tops = Array.from(pool.querySelectorAll<HTMLElement>(".cell-top"));
    const overflows = () => tops.some((t) => t.scrollWidth > t.clientWidth + 0.5);
    for (let level = 1; level <= 3 && overflows(); level++) {
      pool.classList.remove("meta-1", "meta-2", "meta-3");
      pool.classList.add(`meta-${level}`);
    }
  });
}

export function fitNames(root: ParentNode): void {
  fitPoolMeta(root);
  const floor = window.innerWidth < 360 ? 9 : 10;
  const inGrid = new Set<HTMLElement>();
  for (const spec of GRIDS) {
    root.querySelectorAll<HTMLElement>(spec.sel).forEach((grid) => {
      grid.style.gridTemplateColumns = "";
      grid.querySelectorAll<HTMLElement>(".pname[data-full]").forEach((el) => inGrid.add(el));
      if (grid.getBoundingClientRect().width > 0) fitGrid(grid, spec, floor);
    });
  }
  root.querySelectorAll<HTMLElement>(".pname[data-full]").forEach((el) => {
    if (inGrid.has(el) || el.getBoundingClientRect().width === 0) return;
    fitOne(el, floor);
  });
}
