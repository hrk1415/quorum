import { describe, expect, it } from "vitest";
import { formatDate, formatShare, optionColor, pluralize } from "../src/lib/format";

describe("optionColor", () => {
  it("assigns a stable first colour and cycles through the palette", () => {
    const first = optionColor(0);
    expect(first).toMatch(/^#[0-9a-f]{6}$/);
    expect(optionColor(1)).not.toBe(first);
    expect(optionColor(12)).toBe(first);
    expect(optionColor(13)).toBe(optionColor(1));
    expect(new Set(Array.from({ length: 12 }, (_, i) => optionColor(i))).size).toBe(12);
  });

  it("wraps negative indexes and copes with odd input", () => {
    expect(optionColor(-1)).toBe(optionColor(11));
    expect(optionColor(3.9)).toBe(optionColor(3));
    expect(optionColor(Number.NaN)).toBe(optionColor(0));
    expect(optionColor(Number.POSITIVE_INFINITY)).toBe(optionColor(0));
  });
});

describe("formatShare", () => {
  it("renders shares as whole percentages", () => {
    expect(formatShare(0.5)).toBe("50%");
    expect(formatShare(1)).toBe("100%");
    expect(formatShare(0)).toBe("0%");
    expect(formatShare(1 / 3)).toBe("33%");
    expect(formatShare(2 / 3)).toBe("67%");
    expect(formatShare(9 / 17)).toBe("53%");
    expect(formatShare(0.004)).toBe("0%");
    expect(formatShare(0.999)).toBe("100%");
  });

  it("clamps out-of-range and broken values", () => {
    expect(formatShare(1.5)).toBe("100%");
    expect(formatShare(-0.4)).toBe("0%");
    expect(formatShare(Number.NaN)).toBe("0%");
  });
});

describe("pluralize", () => {
  it("picks singular or plural by count", () => {
    expect(pluralize(0, "ballot")).toBe("0 ballots");
    expect(pluralize(1, "ballot")).toBe("1 ballot");
    expect(pluralize(17, "ballot")).toBe("17 ballots");
    expect(pluralize(2, "match", "matches")).toBe("2 matches");
    expect(pluralize(1, "match", "matches")).toBe("1 match");
  });
});

describe("formatDate", () => {
  it("formats ISO timestamps as short UTC dates", () => {
    expect(formatDate("2026-12-24T13:05:01.000Z")).toBe("Dec 24, 2026");
    expect(formatDate("2026-01-01T00:00:00.000Z")).toBe("Jan 1, 2026");
    expect(formatDate("2025-07-04T23:59:59.000Z")).toBe("Jul 4, 2025");
  });

  it("returns an em dash for unparseable dates", () => {
    expect(formatDate("not a date")).toBe("—");
    expect(formatDate("")).toBe("—");
  });
});
