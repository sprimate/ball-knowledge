/**
 * Re-rendering via innerHTML throws away scroll positions and focus. These helpers capture both
 * before a render and restore them afterwards so the UI feels stable (e.g. during the live
 * season simulation, which re-renders every few games).
 */

type Snapshot = {
  scroll: Map<string, { top: number; left: number }>;
  focusKey: string | null;
  selStart: number | null;
  selEnd: number | null;
};

const FOCUS_ATTRS = [
  "data-select-player",
  "data-slot-click",
  "data-team",
  "data-diff",
  "data-pick-diff",
  "data-replace-slot",
  "data-toggle-discount",
  "data-clear-slot",
  "data-age-up",
];

function focusKeyFor(el: Element | null): string | null {
  if (!el || el === document.body) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  for (const attr of FOCUS_ATTRS) {
    const v = el.getAttribute(attr);
    if (v != null) return `[${attr}="${CSS.escape(v)}"]`;
  }
  return null;
}

export function captureUi(root: HTMLElement): Snapshot {
  const scroll = new Map<string, { top: number; left: number }>();
  root.querySelectorAll<HTMLElement>("[data-scroll-key]").forEach((el) => {
    scroll.set(el.dataset.scrollKey!, { top: el.scrollTop, left: el.scrollLeft });
  });
  const active = document.activeElement as HTMLElement | null;
  const inRoot = !!active && root.contains(active);
  let selStart: number | null = null;
  let selEnd: number | null = null;
  if (inRoot && active instanceof HTMLInputElement) {
    try {
      selStart = active.selectionStart;
      selEnd = active.selectionEnd;
    } catch {
      /* number inputs throw on selection access */
    }
  }
  return { scroll, focusKey: inRoot ? focusKeyFor(active) : null, selStart, selEnd };
}

export function restoreUi(root: HTMLElement, snap: Snapshot): void {
  root.querySelectorAll<HTMLElement>("[data-scroll-key]").forEach((el) => {
    const s = snap.scroll.get(el.dataset.scrollKey!);
    if (s) {
      el.scrollTop = s.top;
      el.scrollLeft = s.left;
    }
  });
  if (snap.focusKey) {
    const el = root.querySelector<HTMLElement>(snap.focusKey);
    if (el) {
      el.focus({ preventScroll: true });
      if (el instanceof HTMLInputElement && snap.selStart != null) {
        try {
          el.setSelectionRange(snap.selStart, snap.selEnd ?? snap.selStart);
        } catch {
          /* ignore */
        }
      }
    }
  }
}
