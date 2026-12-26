/** Small presentation helpers shared by the Quorum client components. */

const OPTION_COLORS = [
  "#e0522d",
  "#1f7a8c",
  "#d9a21b",
  "#7b4b94",
  "#3d8b5f",
  "#c2477a",
  "#4a5fc1",
  "#a5652a",
  "#2f8f83",
  "#c73e3e",
  "#5b6c2f",
  "#6d4fc4",
] as const;

/** Stable colour for an option, keyed by its position on the original poll. */
export function optionColor(index: number): string {
  const length = OPTION_COLORS.length;
  const safe = Number.isFinite(index) ? Math.trunc(index) : 0;
  return OPTION_COLORS[((safe % length) + length) % length];
}

/** 0..1 share as a whole percentage. */
export function formatShare(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return "0%";
  return `${Math.round(Math.min(1, share) * 100)}%`;
}

/** "1 ballot" / "17 ballots". */
export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Short UTC date such as "Dec 22, 2026"; an em dash for unparseable input. */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
