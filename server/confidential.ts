import { createHash, randomBytes } from "node:crypto";

export interface BallotCommitment {
  commitment: string;
  salt: string;
  pollId: string;
  createdAt: string;
}

/**
 * Create a salted cryptographic commitment for a ranked-choice ballot so the
 * voter's choice stays blinded until tally verification.
 */
export function createBallotCommitment(
  pollId: string,
  ranking: string[],
  salt = randomBytes(16).toString("hex"),
): BallotCommitment {
  const canonical = JSON.stringify({ pollId, ranking, salt });
  const commitment = createHash("sha256").update(canonical).digest("hex");
  return {
    commitment: `0x${commitment}`,
    salt,
    pollId,
    createdAt: new Date().toISOString(),
  };
}

/** Verify a previously created salted ballot commitment. */
export function verifyBallotCommitment(
  pollId: string,
  ranking: string[],
  salt: string,
  expectedCommitment: string,
): boolean {
  const recomputed = createBallotCommitment(pollId, ranking, salt).commitment;
  return recomputed.toLowerCase() === expectedCommitment.toLowerCase();
}
