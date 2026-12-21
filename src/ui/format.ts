/** Pure display helpers (no game state). */

const SUFFIXES = new Set(["jr", "jr.", "sr", "sr.", "ii", "iii", "iv", "v"]);

/** "Stephen Curry" -> "S. Curry", "Gary Payton II" -> "G. Payton II". */
export function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length < 2) return fullName;
  let last = parts[parts.length - 1];
  let firstIdx = 0;
  let lastIdx = parts.length - 1;
  if (SUFFIXES.has(last.toLowerCase()) && parts.length >= 3) {
    lastIdx = parts.length - 2;
    last = `${parts[lastIdx]} ${last}`;
  }
  if (lastIdx <= firstIdx) return fullName;
  return `${parts[firstIdx].charAt(0)}. ${last}`;
}

/** "Stephen Curry" -> "Curry", "Gary Payton II" -> "Payton II". */
export function lastName(fullName: string): string {
  const short = shortName(fullName);
  return short === fullName ? fullName : short.replace(/^.\. /, "");
}

/** Escape text for safe interpolation into HTML/attributes. */
export function esc(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
