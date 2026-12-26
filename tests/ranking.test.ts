import { describe, expect, it } from "vitest";
import {
  moveRank,
  rankOption,
  rankRemaining,
  remainingOptions,
  unrankOption,
} from "../src/lib/ranking";

const ALL = ["o1", "o2", "o3", "o4"];

describe("rankOption", () => {
  it("appends an option to the end of the ranking", () => {
    expect(rankOption([], "o2")).toEqual(["o2"]);
    expect(rankOption(["o2"], "o4")).toEqual(["o2", "o4"]);
  });

  it("is a no-op copy when the option is already ranked", () => {
    const rankings = ["o3", "o1"];
    const next = rankOption(rankings, "o3");
    expect(next).toEqual(["o3", "o1"]);
    expect(next).not.toBe(rankings);
  });

  it("does not mutate its input", () => {
    const rankings = ["o1"];
    rankOption(rankings, "o2");
    expect(rankings).toEqual(["o1"]);
  });
});

describe("unrankOption", () => {
  it("removes the option wherever it appears", () => {
    expect(unrankOption(["o2", "o4", "o1"], "o4")).toEqual(["o2", "o1"]);
    expect(unrankOption(["o2"], "o2")).toEqual([]);
  });

  it("returns a fresh copy when the option is absent", () => {
    const rankings = ["o1", "o2"];
    const next = unrankOption(rankings, "o9");
    expect(next).toEqual(["o1", "o2"]);
    expect(next).not.toBe(rankings);
  });
});

describe("moveRank", () => {
  it("moves an option one slot up", () => {
    expect(moveRank(["o1", "o2", "o3"], "o3", -1)).toEqual(["o1", "o3", "o2"]);
    expect(moveRank(["o1", "o2"], "o2", -1)).toEqual(["o2", "o1"]);
  });

  it("moves an option one slot down", () => {
    expect(moveRank(["o1", "o2", "o3"], "o1", 1)).toEqual(["o2", "o1", "o3"]);
    expect(moveRank(["o1", "o2"], "o1", 1)).toEqual(["o2", "o1"]);
  });

  it("does nothing at the edges or for unknown options", () => {
    const rankings = ["o1", "o2", "o3"];
    expect(moveRank(rankings, "o1", -1)).toEqual(rankings);
    expect(moveRank(rankings, "o3", 1)).toEqual(rankings);
    expect(moveRank(rankings, "missing", -1)).toEqual(rankings);
    expect(moveRank(rankings, "missing", 1)).toEqual(rankings);
    expect(moveRank([], "o1", 1)).toEqual([]);
    expect(moveRank(rankings, "o2", -1)).not.toBe(rankings);
  });

  it("keeps every option exactly once when shuffling step by step", () => {
    let rankings = ["o1", "o2", "o3", "o4"];
    rankings = moveRank(rankings, "o4", -1);
    rankings = moveRank(rankings, "o4", -1);
    rankings = moveRank(rankings, "o4", -1);
    expect(rankings).toEqual(["o4", "o1", "o2", "o3"]);
    rankings = moveRank(rankings, "o4", 1);
    expect(rankings).toEqual(["o1", "o4", "o2", "o3"]);
    expect([...rankings].sort()).toEqual([...ALL].sort());
  });

  it("never mutates its input", () => {
    const rankings = ["o1", "o2", "o3"];
    moveRank(rankings, "o1", 1);
    expect(rankings).toEqual(["o1", "o2", "o3"]);
  });
});

describe("rankRemaining", () => {
  it("appends unranked options in the poll's listed order", () => {
    expect(rankRemaining(["o3"], ALL)).toEqual(["o3", "o1", "o2", "o4"]);
    expect(rankRemaining([], ALL)).toEqual(ALL);
  });

  it("leaves a complete ranking unchanged (as a fresh copy)", () => {
    const rankings = ["o4", "o2", "o1", "o3"];
    const next = rankRemaining(rankings, ALL);
    expect(next).toEqual(rankings);
    expect(next).not.toBe(rankings);
  });

  it("ignores unknown ids already on the ballot", () => {
    expect(rankRemaining(["ghost", "o2"], ALL)).toEqual(["ghost", "o2", "o1", "o3", "o4"]);
  });
});

describe("remainingOptions", () => {
  it("lists the unranked options in poll order", () => {
    expect(remainingOptions([], ALL)).toEqual(ALL);
    expect(remainingOptions(["o2"], ALL)).toEqual(["o1", "o3", "o4"]);
    expect(remainingOptions(["o4", "o3", "o2", "o1"], ALL)).toEqual([]);
  });

  it("does not mutate the ranking or the option list", () => {
    const rankings = ["o2"];
    const all = [...ALL];
    remainingOptions(rankings, all);
    rankRemaining(rankings, all);
    expect(rankings).toEqual(["o2"]);
    expect(all).toEqual(ALL);
  });
});

describe("ballot editing flow", () => {
  it("supports add, reorder, remove and complete-in-order", () => {
    let rankings: string[] = [];
    rankings = rankOption(rankings, "o3");
    rankings = rankOption(rankings, "o3"); // duplicate click
    rankings = rankOption(rankings, "o1");
    rankings = moveRank(rankings, "o1", -1);
    expect(rankings).toEqual(["o1", "o3"]);
    expect(remainingOptions(rankings, ALL)).toEqual(["o2", "o4"]);

    rankings = unrankOption(rankings, "o1");
    expect(rankings).toEqual(["o3"]);

    rankings = rankRemaining(rankings, ALL);
    expect(rankings).toEqual(["o3", "o1", "o2", "o4"]);
    expect(remainingOptions(rankings, ALL)).toEqual([]);
  });
});
