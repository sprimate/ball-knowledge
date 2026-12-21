import { devices } from "@playwright/test";

/**
 * Device matrix. Each entry becomes one Playwright project named by `id`.
 * Descriptors come from Playwright's `devices`, so isMobile / hasTouch / DPR / UA are real.
 * iPhone descriptors default to WebKit; we run them in Chromium too (the id without "-webkit").
 */
export type DeviceClass = "phone" | "phone-landscape" | "tablet" | "desktop";

export interface DeviceEntry {
  id: string;
  label: string;
  klass: DeviceClass;
  browserName: "chromium" | "webkit";
  use: Record<string, unknown>;
}

function d(name: string): Record<string, unknown> {
  const desc = devices[name];
  if (!desc) throw new Error(`Unknown Playwright device: ${name}`);
  const { defaultBrowserType: _ignored, ...rest } = desc as typeof desc & { defaultBrowserType?: string };
  return rest;
}

function desktop(width: number, height: number): Record<string, unknown> {
  const { defaultBrowserType: _ignored, ...rest } = devices["Desktop Chrome"] as any;
  return { ...rest, viewport: { width, height }, screen: { width, height } };
}

const base: Array<Omit<DeviceEntry, "browserName"> & { webkit?: boolean }> = [
  // Portrait phones
  { id: "iphone-5", label: "iPhone SE 1st gen / 5 (320x568)", klass: "phone", use: d("iPhone SE"), webkit: true },
  { id: "galaxy-s8", label: "Galaxy S8 (360x740)", klass: "phone", use: d("Galaxy S8") },
  { id: "iphone-se", label: "iPhone SE 3rd gen (375x667)", klass: "phone", use: d("iPhone SE (3rd gen)"), webkit: true },
  { id: "iphone-14", label: "iPhone 14 (390x664 in Safari)", klass: "phone", use: d("iPhone 14"), webkit: true },
  { id: "iphone-15-pro", label: "iPhone 15 Pro (393x659 in Safari)", klass: "phone", use: d("iPhone 15 Pro"), webkit: true },
  { id: "pixel-7", label: "Pixel 7 (412x839 in Chrome)", klass: "phone", use: d("Pixel 7") },
  // Landscape phones
  { id: "iphone-se-landscape", label: "iPhone SE landscape (667x375)", klass: "phone-landscape", use: d("iPhone SE (3rd gen) landscape"), webkit: true },
  { id: "iphone-14-landscape", label: "iPhone 14 landscape (750x340)", klass: "phone-landscape", use: d("iPhone 14 landscape"), webkit: true },
  { id: "pixel-7-landscape", label: "Pixel 7 landscape (863x360)", klass: "phone-landscape", use: d("Pixel 7 landscape") },
  // Tablets
  { id: "ipad-mini", label: "iPad Mini portrait (768x1024)", klass: "tablet", use: d("iPad Mini") },
  { id: "ipad-pro-11-landscape", label: "iPad Pro 11 landscape (1194x834)", klass: "tablet", use: d("iPad Pro 11 landscape") },
  // Desktop
  { id: "desktop-1366", label: "Desktop 1366x768", klass: "desktop", use: desktop(1366, 768) },
  { id: "desktop-1920", label: "Desktop 1920x1080", klass: "desktop", use: desktop(1920, 1080) },
  { id: "desktop-2560", label: "Desktop ultrawide 2560x1080", klass: "desktop", use: desktop(2560, 1080) },
];

export const ALL_DEVICES: DeviceEntry[] = base.flatMap(({ webkit, ...e }) => {
  const out: DeviceEntry[] = [{ ...e, browserName: "chromium" }];
  if (webkit) out.push({ ...e, id: `${e.id}-webkit`, label: `${e.label} [WebKit]`, browserName: "webkit" });
  return out;
});

/**
 * DEVICES env filter: comma-separated ids; `*` globs (e.g. `iphone-*`); class names
 * (`phone`, `phone-landscape`, `tablet`, `desktop`); `chromium` / `webkit`; `all`. Empty = all.
 */
export function selectDevices(filter = process.env.DEVICES ?? ""): DeviceEntry[] {
  const terms = filter.split(",").map((s) => s.trim()).filter(Boolean);
  if (!terms.length || terms.includes("all")) return ALL_DEVICES;
  const match = (dev: DeviceEntry, t: string) => {
    if (t === dev.klass || t === dev.browserName) return true;
    if (t.includes("*")) return new RegExp(`^${t.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(dev.id);
    return t === dev.id;
  };
  const picked = ALL_DEVICES.filter((dev) => terms.some((t) => match(dev, t)));
  if (!picked.length) throw new Error(`DEVICES="${filter}" matched nothing. Known: ${ALL_DEVICES.map((x) => x.id).join(", ")}`);
  return picked;
}
