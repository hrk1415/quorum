/**
 * Instant-runoff voting (ranked-choice) tally.
 *
 * Rules:
 *  - Every round counts each continuing ballot for its highest-ranked
 *    continuing option. Ballots with no continuing option are exhausted and
 *    drop out of the denominator.
 *  - An option wins as soon as it holds a strict majority of continuing
 *    ballots: votes >= floor(active / 2) + 1.
 *  - Otherwise the lowest option is eliminated. If several options tie for
 *    lowest:
 *      · if every remaining option is tied, the poll ends in a tie;
 *      · otherwise the tied option ranked on the fewest ballots overall is
 *        eliminated; if still tied, the one listed later on the poll goes.
 *  - Rounds repeat with the eliminated option's ballots transferring to their
 *    next continuing preference.
 *
 * The function is pure and deterministic: inputs are never mutated.
 */
import type { IrvResult, PollOption, Round, RoundCount } from "./types";

function buildRound(
  roundNumber: number,
  activeBallots: number,
  totalBallots: number,
  continuing: readonly string[],
  votes: ReadonlyMap<string, number>,
  orderIndex: ReadonlyMap<string, number>,
  eliminatedId: string | null,
  elimination: Round["elimination"],
): Round {
  const threshold = Math.floor(activeBallots / 2) + 1;
  const counts: RoundCount[] = [...continuing]
    .map((optionId) => {
      const count = votes.get(optionId) ?? 0;
      return {
        optionId,
        votes: count,
        share: activeBallots > 0 ? count / activeBallots : 0,
        eliminated: optionId === eliminatedId,
      };
    })
    .sort((a, b) => {
      if (b.votes !== a.votes) return b.votes - a.votes;
      return (orderIndex.get(a.optionId) ?? 0) - (orderIndex.get(b.optionId) ?? 0);
    });

  return {
    round: roundNumber,
    activeBallots,
    exhaustedBallots: totalBallots - activeBallots,
    threshold,
    counts,
    eliminatedId,
    elimination,
  };
}

export function tallyIrv(
  options: readonly PollOption[],
  ballots: readonly (readonly string[])[],
): IrvResult {
  const totalBallots = ballots.length;

  if (totalBallots === 0) {
    return { outcome: "no-ballots", winnerId: null, tiedIds: [], rounds: [], totalBallots: 0 };
  }

  const orderIndex = new Map<string, number>();
  options.forEach((option, index) => orderIndex.set(option.id, index));

  // Normalise each ballot: keep known, unique option ids in their given order.
  const normalised: string[][] = ballots.map((rankings) => {
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const id of rankings) {
      if (!orderIndex.has(id) || seen.has(id)) continue;
      seen.add(id);
      kept.push(id);
    }
    return kept;
  });

  const rounds: Round[] = [];
  let continuing: string[] = options.map((option) => option.id);

  if (continuing.length === 0) {
    return {
      outcome: "exhausted",
      winnerId: null,
      tiedIds: [],
      rounds: [],
      totalBallots,
    };
  }

  let guard = options.length + 2;

  while (continuing.length > 0 && guard > 0) {
    guard -= 1;

    const continuingSet = new Set(continuing);
    const votes = new Map<string, number>();
    const mentions = new Map<string, number>();
    for (const id of continuing) {
      votes.set(id, 0);
      mentions.set(id, 0);
    }

    let activeBallots = 0;

    for (const rankings of normalised) {
      let counted = false;
      for (const id of rankings) {
        if (!continuingSet.has(id)) continue;
        mentions.set(id, (mentions.get(id) ?? 0) + 1);
        if (!counted) {
          votes.set(id, (votes.get(id) ?? 0) + 1);
          counted = true;
        }
      }
      if (counted) activeBallots += 1;
    }

    const roundNumber = rounds.length + 1;

    // Every ballot exhausted: nobody can reach a majority.
    if (activeBallots === 0) {
      rounds.push(
        buildRound(roundNumber, 0, totalBallots, continuing, votes, orderIndex, null, null),
      );
      return { outcome: "exhausted", winnerId: null, tiedIds: [], rounds, totalBallots };
    }

    const threshold = Math.floor(activeBallots / 2) + 1;

    let topId: string | null = null;
    let topVotes = -1;
    let lowestVotes = Number.POSITIVE_INFINITY;
    for (const id of continuing) {
      const count = votes.get(id) ?? 0;
      if (count > topVotes) {
        topVotes = count;
        topId = id;
      }
      if (count < lowestVotes) lowestVotes = count;
    }

    // Strict majority wins immediately.
    if (topId !== null && topVotes >= threshold) {
      rounds.push(
        buildRound(roundNumber, activeBallots, totalBallots, continuing, votes, orderIndex, null, null),
      );
      return { outcome: "winner", winnerId: topId, tiedIds: [], rounds, totalBallots };
    }

    const tiedLowest = continuing.filter((id) => (votes.get(id) ?? 0) === lowestVotes);

    // Every remaining option is tied for last: the poll is a tie.
    if (tiedLowest.length === continuing.length) {
      rounds.push(
        buildRound(roundNumber, activeBallots, totalBallots, continuing, votes, orderIndex, null, null),
      );
      return {
        outcome: "tie",
        winnerId: null,
        tiedIds: [...continuing],
        rounds,
        totalBallots,
      };
    }

    let eliminatedId: string;
    let elimination: Round["elimination"];

    if (tiedLowest.length === 1) {
      eliminatedId = tiedLowest[0];
      elimination = "fewest";
    } else {
      // Fewest overall rankings first; if still tied, the later-listed option.
      const ranked = [...tiedLowest].sort((a, b) => {
        const mentionDiff = (mentions.get(a) ?? 0) - (mentions.get(b) ?? 0);
        if (mentionDiff !== 0) return mentionDiff;
        return (orderIndex.get(b) ?? 0) - (orderIndex.get(a) ?? 0);
      });
      eliminatedId = ranked[0];
      elimination = "tie-break";
    }

    rounds.push(
      buildRound(
        roundNumber,
        activeBallots,
        totalBallots,
        continuing,
        votes,
        orderIndex,
        eliminatedId,
        elimination,
      ),
    );

    continuing = continuing.filter((id) => id !== eliminatedId);
  }

  // Defensive fallback: the loop above always returns.
  return { outcome: "tie", winnerId: null, tiedIds: continuing, rounds, totalBallots };
}
