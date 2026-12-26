/**
 * Pure helpers for editing a ballot ranking. Every function returns a new
 * array, so React state updates stay simple and tests can pin the behaviour.
 */

/** Append an option to the end of the ranking; a no-op copy if already ranked. */
export function rankOption(rankings: readonly string[], optionId: string): string[] {
  return rankings.includes(optionId) ? [...rankings] : [...rankings, optionId];
}

/** Remove an option from the ranking wherever it is. */
export function unrankOption(rankings: readonly string[], optionId: string): string[] {
  return rankings.filter((id) => id !== optionId);
}

/** Swap an option with its neighbour one slot up (-1) or down (+1). */
export function moveRank(rankings: readonly string[], optionId: string, direction: -1 | 1): string[] {
  const index = rankings.indexOf(optionId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= rankings.length) return [...rankings];
  const next = [...rankings];
  next[index] = next[target];
  next[target] = rankings[index];
  return next;
}

/** Append every option that isn't ranked yet, keeping the poll's listed order. */
export function rankRemaining(rankings: readonly string[], allOptionIds: readonly string[]): string[] {
  const ranked = new Set(rankings);
  return [...rankings, ...allOptionIds.filter((id) => !ranked.has(id))];
}

/** Options that are not on the ballot yet, in the poll's listed order. */
export function remainingOptions(rankings: readonly string[], allOptionIds: readonly string[]): string[] {
  const ranked = new Set(rankings);
  return allOptionIds.filter((id) => !ranked.has(id));
}
