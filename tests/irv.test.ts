import { describe, expect, it } from "vitest";
import { tallyIrv } from "../src/lib/irv";
import type { IrvResult, PollOption } from "../src/lib/types";
import { seedPolls } from "../server/seed";

/** Options get ids o1, o2, ... in the order given. */
function opts(...labels: string[]): PollOption[] {
  return labels.map((label, index) => ({ id: `o${index + 1}`, label }));
}

const id = (n: number) => `o${n}`;

function lastRound(result: IrvResult) {
  return result.rounds[result.rounds.length - 1];
}

describe("tallyIrv — basic outcomes", () => {
  it("reports no-ballots without any rounds when nobody voted", () => {
    expect(tallyIrv(opts("A", "B", "C"), [])).toEqual({
      outcome: "no-ballots",
      winnerId: null,
      tiedIds: [],
      rounds: [],
      totalBallots: 0,
    });
  });

  it("declares a first-round winner on a strict majority", () => {
    const result = tallyIrv(opts("A", "B", "C"), [[id(1)], [id(1)], [id(1)], [id(1)], [id(2)]]);
    expect(result).toEqual({
      outcome: "winner",
      winnerId: id(1),
      tiedIds: [],
      totalBallots: 5,
      rounds: [
        {
          round: 1,
          activeBallots: 5,
          exhaustedBallots: 0,
          threshold: 3,
          eliminatedId: null,
          elimination: null,
          counts: [
            { optionId: id(1), votes: 4, share: 0.8, eliminated: false },
            { optionId: id(2), votes: 1, share: 0.2, eliminated: false },
            { optionId: id(3), votes: 0, share: 0, eliminated: false },
          ],
        },
      ],
    });
  });

  it("treats exactly half as not a majority", () => {
    const result = tallyIrv(opts("A", "B"), [[id(1)], [id(1)], [id(2)], [id(2)]]);
    expect(result.outcome).toBe("tie");
    expect(result.winnerId).toBeNull();
    expect(result.tiedIds).toEqual([id(1), id(2)]);
    expect(result.rounds).toHaveLength(1);
    const round = result.rounds[0];
    expect(round.threshold).toBe(3);
    expect(round.activeBallots).toBe(4);
    expect(round.eliminatedId).toBeNull();
    expect(round.counts.map((count) => [count.optionId, count.votes, count.share])).toEqual([
      [id(1), 2, 0.5],
      [id(2), 2, 0.5],
    ]);
  });

  it("transfers an eliminated option's ballots to their next choice", () => {
    const result = tallyIrv(
      opts("A", "B", "C"),
      [
        [id(1)],
        [id(1)],
        [id(1)],
        [id(1)],
        [id(2), id(3)],
        [id(2), id(3)],
        [id(3), id(2)],
        [id(3), id(2)],
        [id(3), id(2)],
      ],
    );

    expect(result.outcome).toBe("winner");
    expect(result.winnerId).toBe(id(3));
    expect(result.totalBallots).toBe(9);
    expect(result.rounds).toHaveLength(2);

    const [first, second] = result.rounds;
    expect(first.round).toBe(1);
    expect(first.threshold).toBe(5);
    expect(first.eliminatedId).toBe(id(2));
    expect(first.elimination).toBe("fewest");
    expect(first.counts.map((count) => [count.optionId, count.votes, count.eliminated])).toEqual([
      [id(1), 4, false],
      [id(3), 3, false],
      [id(2), 2, true],
    ]);

    expect(second.round).toBe(2);
    expect(second.activeBallots).toBe(9);
    expect(second.exhaustedBallots).toBe(0);
    expect(second.threshold).toBe(5);
    expect(second.eliminatedId).toBeNull();
    expect(second.counts).toEqual([
      { optionId: id(3), votes: 5, share: 5 / 9, eliminated: false },
      { optionId: id(1), votes: 4, share: 4 / 9, eliminated: false },
    ]);
  });

  it("drops exhausted ballots from the denominator and the majority threshold", () => {
    // Round 1: A 3, B 2, C 2. B and C tie on first choices and mentions (2 each),
    // so the later-listed C is eliminated. C's two ballots ranked only C.
    // Round 2: A 3, B 2 with 5 active ballots and 2 exhausted — 3 is a majority.
    const result = tallyIrv(
      opts("A", "B", "C"),
      [[id(1)], [id(1)], [id(1)], [id(2), id(1)], [id(2), id(1)], [id(3)], [id(3)]],
    );

    expect(result.outcome).toBe("winner");
    expect(result.winnerId).toBe(id(1));
    expect(result.rounds).toHaveLength(2);

    const [first, second] = result.rounds;
    expect(first.activeBallots).toBe(7);
    expect(first.exhaustedBallots).toBe(0);
    expect(first.threshold).toBe(4);
    expect(first.eliminatedId).toBe(id(3));
    expect(first.elimination).toBe("tie-break");
    expect(first.counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 3],
      [id(2), 2],
      [id(3), 2],
    ]);

    expect(second.activeBallots).toBe(5);
    expect(second.exhaustedBallots).toBe(2);
    expect(second.threshold).toBe(3);
    expect(second.eliminatedId).toBeNull();
    expect(second.counts).toEqual([
      { optionId: id(1), votes: 3, share: 0.6, eliminated: false },
      { optionId: id(2), votes: 2, share: 0.4, eliminated: false },
    ]);
  });
});

describe("tallyIrv — elimination ties", () => {
  it("breaks a tie for last by fewest overall rankings, ahead of listed order", () => {
    // Options are listed A, C, B (ids o1, o2, o3). B (last on the poll) is
    // named on more ballots than C, so C is eliminated first despite being
    // listed earlier.
    const result = tallyIrv(
      opts("A", "C", "B"),
      [[id(1)], [id(1)], [id(1)], [id(1)], [id(3)], [id(3)], [id(2), id(3)], [id(2), id(3)]],
    );

    const first = result.rounds[0];
    expect(first.counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 4],
      [id(2), 2],
      [id(3), 2],
    ]);
    expect(first.eliminatedId).toBe(id(2));
    expect(first.elimination).toBe("tie-break");

    // C's two ballots transfer to B → 4–4 with two candidates left: a tie.
    expect(result.rounds).toHaveLength(2);
    expect(result.outcome).toBe("tie");
    expect(result.winnerId).toBeNull();
    expect(result.tiedIds).toEqual([id(1), id(3)]);
    expect(result.rounds[1].counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 4],
      [id(3), 4],
    ]);
    expect(result.rounds[1].eliminatedId).toBeNull();
  });

  it("breaks a lowest-option tie by listed order when rankings are also level", () => {
    // A 4, B 2, C 2. B and C are each named on exactly two ballots, so the
    // tie-break falls through to listed order and eliminates C (listed later).
    // One C ballot transfers to A, the other exhausts; A then wins 5 of 7.
    const result = tallyIrv(
      opts("A", "B", "C"),
      [[id(1)], [id(1)], [id(1)], [id(1)], [id(2)], [id(2)], [id(3)], [id(3), id(1)]],
    );

    expect(result.rounds).toHaveLength(2);
    const [first, second] = result.rounds;
    expect(first.threshold).toBe(5);
    expect(first.counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 4],
      [id(2), 2],
      [id(3), 2],
    ]);
    expect(first.eliminatedId).toBe(id(3));
    expect(first.elimination).toBe("tie-break");

    expect(second.activeBallots).toBe(7);
    expect(second.exhaustedBallots).toBe(1);
    expect(second.threshold).toBe(4);
    expect(second.counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 5],
      [id(2), 2],
    ]);
    expect(result.outcome).toBe("winner");
    expect(result.winnerId).toBe(id(1));
  });

  it("breaks a last-place tie by listed order when rankings are also level (later option goes first)", () => {
    // A 4, B 2, C 2: A is exactly half (not a majority). B and C are tied on
    // votes and each is named on only their own two ballots, so the later
    // listed option C is eliminated. C's ballots exhaust; A then wins with 4
    // of the 6 continuing ballots (threshold 4).
    const result = tallyIrv(
      opts("A", "B", "C"),
      [[id(1)], [id(1)], [id(1)], [id(1)], [id(2)], [id(2)], [id(3)], [id(3)]],
    );

    expect(result.rounds).toHaveLength(2);
    const [first, second] = result.rounds;
    expect(first.threshold).toBe(5);
    expect(first.counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 4],
      [id(2), 2],
      [id(3), 2],
    ]);
    expect(first.eliminatedId).toBe(id(3));
    expect(first.elimination).toBe("tie-break");

    expect(second.activeBallots).toBe(6);
    expect(second.exhaustedBallots).toBe(2);
    expect(second.threshold).toBe(4);
    expect(second.counts.map((count) => [count.optionId, count.votes, count.share])).toEqual([
      [id(1), 4, 4 / 6],
      [id(2), 2, 2 / 6],
    ]);
    expect(result.outcome).toBe("winner");
    expect(result.winnerId).toBe(id(1));
  });

  it("ends the poll in a tie when every remaining option is level", () => {
    const result = tallyIrv(opts("A", "B", "C"), [[id(3)], [id(2)], [id(1)], [id(1)], [id(2)], [id(3)]]);
    expect(result.outcome).toBe("tie");
    expect(result.winnerId).toBeNull();
    expect(result.tiedIds).toEqual([id(1), id(2), id(3)]);
    expect(result.rounds).toHaveLength(1);
    const round = result.rounds[0];
    expect(round.threshold).toBe(4);
    expect(round.activeBallots).toBe(6);
    expect(round.eliminatedId).toBeNull();
    // Sorted by votes (all equal) and then original poll order.
    expect(round.counts.map((count) => count.optionId)).toEqual([id(1), id(2), id(3)]);
    expect(round.counts.every((count) => count.votes === 2 && count.share === 1 / 3)).toBe(true);
  });

  it("a two-candidate tie after transfers is a tie, not an arbitrary elimination", () => {
    const result = tallyIrv(
      opts("A", "B", "C"),
      [[id(1)], [id(1)], [id(1)], [id(2)], [id(2)], [id(2)], [id(3), id(1)], [id(3), id(2)]],
    );
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0].eliminatedId).toBe(id(3));
    expect(result.rounds[0].elimination).toBe("fewest");
    expect(result.outcome).toBe("tie");
    expect(result.tiedIds).toEqual([id(1), id(2)]);
    expect(result.rounds[1].counts.map((count) => [count.optionId, count.votes, count.share])).toEqual([
      [id(1), 4, 0.5],
      [id(2), 4, 0.5],
    ]);
  });

  it("eliminates zero-vote options one at a time, latest listed first", () => {
    const result = tallyIrv(opts("A", "B", "C", "D"), [[id(1)], [id(1)], [id(2)], [id(2)]]);

    expect(result.rounds).toHaveLength(3);
    expect(result.rounds[0].eliminatedId).toBe(id(4));
    expect(result.rounds[0].elimination).toBe("tie-break");
    expect(result.rounds[0].counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 2],
      [id(2), 2],
      [id(3), 0],
      [id(4), 0],
    ]);

    expect(result.rounds[1].eliminatedId).toBe(id(3));
    expect(result.rounds[1].elimination).toBe("fewest");
    expect(result.rounds[1].counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 2],
      [id(2), 2],
      [id(3), 0],
    ]);

    expect(result.rounds[2].eliminatedId).toBeNull();
    expect(result.outcome).toBe("tie");
    expect(result.tiedIds).toEqual([id(1), id(2)]);
    expect(result.rounds[2].threshold).toBe(3);
  });

  it("orders equal-vote counts by their original poll position", () => {
    const result = tallyIrv(opts("First", "Second", "Third"), [[id(3)], [id(2)], [id(1)]]);
    expect(result.rounds[0].counts.map((count) => count.optionId)).toEqual([id(1), id(2), id(3)]);
    expect(result.outcome).toBe("tie");
  });
});

describe("tallyIrv — robustness", () => {
  it("ignores unknown and repeated ids on a ballot", () => {
    const result = tallyIrv(
      opts("A", "B"),
      [["ghost", id(1), id(1), id(2)], [id(2), id(2)], ["phantom"]],
    );

    expect(result.totalBallots).toBe(3);
    expect(result.outcome).toBe("tie");
    expect(result.tiedIds).toEqual([id(1), id(2)]);
    const round = result.rounds[0];
    expect(round.activeBallots).toBe(2);
    expect(round.exhaustedBallots).toBe(1);
    expect(round.threshold).toBe(2);
    expect(round.counts).toEqual([
      { optionId: id(1), votes: 1, share: 0.5, eliminated: false },
      { optionId: id(2), votes: 1, share: 0.5, eliminated: false },
    ]);
  });

  it("reports exhausted when no ballot names a real option", () => {
    const result = tallyIrv(opts("A", "B"), [["ghost"], ["phantom", "ghost"]]);
    expect(result).toEqual({
      outcome: "exhausted",
      winnerId: null,
      tiedIds: [],
      totalBallots: 2,
      rounds: [
        {
          round: 1,
          activeBallots: 0,
          exhaustedBallots: 2,
          threshold: 1,
          eliminatedId: null,
          elimination: null,
          counts: [
            { optionId: id(1), votes: 0, share: 0, eliminated: false },
            { optionId: id(2), votes: 0, share: 0, eliminated: false },
          ],
        },
      ],
    });
  });

  it("handles a poll with no options", () => {
    expect(tallyIrv([], [])).toEqual({
      outcome: "no-ballots",
      winnerId: null,
      tiedIds: [],
      rounds: [],
      totalBallots: 0,
    });
    expect(tallyIrv([], [[id(1)]])).toEqual({
      outcome: "exhausted",
      winnerId: null,
      tiedIds: [],
      rounds: [],
      totalBallots: 1,
    });
  });

  it("never mutates its inputs", () => {
    const options = opts("A", "B", "C");
    const ballots = [
      [id(2), id(3)],
      [id(1)],
      [id(3), id(1)],
      [id(1), id(2)],
      [id(2), id(1)],
    ];
    const optionsBefore = JSON.stringify(options);
    const ballotsBefore = JSON.stringify(ballots);

    const result = tallyIrv(options, ballots);

    expect(JSON.stringify(options)).toBe(optionsBefore);
    expect(JSON.stringify(ballots)).toBe(ballotsBefore);
    expect(result.totalBallots).toBe(5);
  });

  it("is deterministic for repeated calls", () => {
    const options = opts("A", "B", "C", "D");
    const ballots = [
      [id(1), id(2)],
      [id(2), id(3)],
      [id(3), id(1)],
      [id(4), id(3)],
      [id(2)],
      [id(3), id(4)],
      [id(1)],
    ];
    expect(tallyIrv(options, ballots)).toEqual(tallyIrv(options, ballots));
  });
});

describe("tallyIrv — seeded demo polls", () => {
  const seeds = seedPolls(new Date("2026-12-24T12:00:00.000Z"));
  const optionsFor = (index: number): PollOption[] =>
    seeds[index].options.map((label, i) => ({ id: `o${i + 1}`, label }));

  it("plays out the demo poll in three rounds with a tie-break and a comeback", () => {
    const demoIndex = seeds.findIndex((seed) => seed.id === "demo");
    expect(demoIndex).toBeGreaterThanOrEqual(0);
    const result = tallyIrv(optionsFor(demoIndex), seeds[demoIndex].ballots);

    expect(result.totalBallots).toBe(17);
    expect(result.outcome).toBe("winner");
    expect(result.winnerId).toBe(id(1));
    expect(result.rounds).toHaveLength(3);

    const [first, second, third] = result.rounds;

    expect(first.threshold).toBe(9);
    expect(first.counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 7],
      [id(2), 5],
      [id(3), 3],
      [id(4), 2],
    ]);
    expect(first.eliminatedId).toBe(id(4));
    expect(first.elimination).toBe("fewest");

    // Kyoto and Reykjavík tie on 5 first choices; Reykjavík is named on fewer
    // ballots overall, so it is eliminated on the tie-break.
    expect(second.threshold).toBe(9);
    expect(second.counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 7],
      [id(2), 5],
      [id(3), 5],
    ]);
    expect(second.eliminatedId).toBe(id(3));
    expect(second.elimination).toBe("tie-break");

    expect(third.threshold).toBe(9);
    expect(third.activeBallots).toBe(17);
    expect(third.exhaustedBallots).toBe(0);
    expect(third.eliminatedId).toBeNull();
    expect(third.counts).toEqual([
      { optionId: id(1), votes: 9, share: 9 / 17, eliminated: false },
      { optionId: id(2), votes: 8, share: 8 / 17, eliminated: false },
    ]);
  });

  it("plays out the closed book club poll in two rounds", () => {
    const booksIndex = seeds.findIndex((seed) => seed.id === "books");
    expect(booksIndex).toBeGreaterThanOrEqual(0);
    expect(seeds[booksIndex].status).toBe("closed");
    const result = tallyIrv(optionsFor(booksIndex), seeds[booksIndex].ballots);

    expect(result.totalBallots).toBe(9);
    expect(result.outcome).toBe("winner");
    expect(result.winnerId).toBe(id(1));
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0].counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 4],
      [id(2), 3],
      [id(3), 2],
    ]);
    expect(result.rounds[0].eliminatedId).toBe(id(3));
    expect(result.rounds[1].counts.map((count) => [count.optionId, count.votes])).toEqual([
      [id(1), 5],
      [id(2), 4],
    ]);
  });
});

// Deterministic PRNG so the property sweep is reproducible.
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("tallyIrv — invariants over random elections", () => {
  it("holds for 150 generated elections", () => {
    const random = mulberry32(20261224);

    for (let scenario = 0; scenario < 150; scenario++) {
      const optionCount = 2 + Math.floor(random() * 10);
      const ballotCount = 1 + Math.floor(random() * 45);
      const options = opts(...Array.from({ length: optionCount }, (_, i) => `Option ${i + 1}`));
      const optionIds = options.map((option) => option.id);

      const ballots: string[][] = [];
      for (let b = 0; b < ballotCount; b++) {
        const rankings = [...optionIds];
        // Fisher–Yates shuffle, then keep a random non-empty prefix (partial ballot).
        for (let i = rankings.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1));
          [rankings[i], rankings[j]] = [rankings[j], rankings[i]];
        }
        const length = 1 + Math.floor(random() * optionCount);
        ballots.push(rankings.slice(0, length));
      }

      const result = tallyIrv(options, ballots);
      const label = `scenario ${scenario}`;

      expect(result.totalBallots, label).toBe(ballotCount);
      expect(["winner", "tie", "exhausted"]).toContain(result.outcome);
      expect(result.rounds.length, label).toBeGreaterThanOrEqual(1);
      expect(result.rounds.length, label).toBeLessThanOrEqual(optionCount);

      const eliminatedOverall = new Set<string>();
      result.rounds.forEach((round, index) => {
        const isLast = index === result.rounds.length - 1;
        expect(round.round, label).toBe(index + 1);
        expect(round.activeBallots + round.exhaustedBallots, label).toBe(ballotCount);
        expect(round.threshold, label).toBe(Math.floor(round.activeBallots / 2) + 1);
        expect(round.counts.length, label).toBe(optionCount - index);

        const votes = round.counts.map((count) => count.votes);
        expect(votes.reduce((sum, value) => sum + value, 0), label).toBe(round.activeBallots);
        for (const count of round.counts) {
          expect(optionIds, label).toContain(count.optionId);
          expect(Number.isFinite(count.share), label).toBe(true);
          expect(count.share, label).toBeCloseTo(
            round.activeBallots > 0 ? count.votes / round.activeBallots : 0,
            12,
          );
        }
        for (let i = 1; i < round.counts.length; i++) {
          const previous = round.counts[i - 1];
          const current = round.counts[i];
          expect(previous.votes, label).toBeGreaterThanOrEqual(current.votes);
          if (previous.votes === current.votes) {
            expect(optionIds.indexOf(previous.optionId), label).toBeLessThan(
              optionIds.indexOf(current.optionId),
            );
          }
        }

        const flagged = round.counts.filter((count) => count.eliminated);
        if (isLast) {
          expect(round.eliminatedId, label).toBeNull();
          expect(flagged, label).toHaveLength(0);
        } else {
          expect(round.eliminatedId, label).not.toBeNull();
          expect(flagged.map((count) => count.optionId), label).toEqual([round.eliminatedId]);
          expect(round.activeBallots, label).toBeGreaterThan(0);
          expect(round.counts[0].votes, label).toBeLessThan(round.threshold);
          // A non-final round can only happen when someone was uniquely or tie-break lowest.
          const lowest = Math.min(...votes);
          const lowestCount = votes.filter((value) => value === lowest).length;
          expect(lowestCount, label).toBeLessThan(round.counts.length);
          if (round.elimination === "tie-break") expect(lowestCount, label).toBeGreaterThan(1);
          if (round.elimination === "fewest") expect(lowestCount, label).toBe(1);
          eliminatedOverall.add(round.eliminatedId as string);
        }
      });

      const final = lastRound(result);
      if (result.outcome === "winner") {
        expect(result.winnerId, label).not.toBeNull();
        expect(typeof result.winnerId === "string" && optionIds.includes(result.winnerId), label).toBe(true);
        expect(result.tiedIds, label).toEqual([]);
        expect(final.counts[0].optionId, label).toBe(result.winnerId);
        expect(final.counts[0].votes, label).toBeGreaterThanOrEqual(final.threshold);
        expect(final.counts[0].votes * 2, label).toBeGreaterThan(final.activeBallots);
        expect(eliminatedOverall.has(result.winnerId as string), label).toBe(false);
      } else if (result.outcome === "tie") {
        expect(result.winnerId, label).toBeNull();
        expect(result.tiedIds.length, label).toBeGreaterThanOrEqual(2);
        expect(new Set(result.tiedIds).size, label).toBe(result.tiedIds.length);
        expect(result.tiedIds, label).toEqual(final.counts.map((count) => count.optionId));
        expect(new Set(final.counts.map((count) => count.votes)).size, label).toBe(1);
        expect(final.threshold, label).toBeGreaterThan(final.counts[0].votes);
        for (const tied of result.tiedIds) expect(eliminatedOverall.has(tied), label).toBe(false);
      } else {
        expect(result.winnerId, label).toBeNull();
        expect(final.activeBallots, label).toBe(0);
      }
    }
  });
});
