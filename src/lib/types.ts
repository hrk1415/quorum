/**
 * Shared domain and API types for Quorum, imported by the server, the browser
 * client and the tests.
 */

export type PollStatus = "open" | "closed";

export interface PollOption {
  id: string;
  label: string;
}

export interface Poll {
  id: string;
  title: string;
  description: string;
  options: PollOption[];
  status: PollStatus;
  createdAt: string;
}

export interface PollSummary {
  id: string;
  title: string;
  description: string;
  optionCount: number;
  ballotCount: number;
  status: PollStatus;
  createdAt: string;
}

/** A stored ballot as shown back to the voter who cast it. */
export interface BallotView {
  rankings: string[];
  createdAt: string;
  /** Present when the ballot was cast with a verified Primus zkTLS identity proof. */
  verified?: VerifiedIdentity | null;
}

export type EliminationReason = "fewest" | "tie-break";

export interface RoundCount {
  optionId: string;
  votes: number;
  /** Share of the round's continuing (non-exhausted) ballots, 0..1. */
  share: number;
  eliminated: boolean;
}

export interface Round {
  /** 1-based round number. */
  round: number;
  /** Ballots that still rank at least one continuing option. */
  activeBallots: number;
  /** Ballots with no continuing option left. */
  exhaustedBallots: number;
  /** Votes needed for a strict majority: floor(activeBallots / 2) + 1. */
  threshold: number;
  /** Continuing options, sorted by votes desc then original poll order. */
  counts: RoundCount[];
  /** Option eliminated at the end of this round, if any. */
  eliminatedId: string | null;
  elimination: EliminationReason | null;
}

export type IrvOutcome = "winner" | "tie" | "exhausted" | "no-ballots";

export interface IrvResult {
  outcome: IrvOutcome;
  winnerId: string | null;
  /** Remaining options when the outcome is a tie (two or more ids). */
  tiedIds: string[];
  rounds: Round[];
  totalBallots: number;
}

// ---------------------------------------------------------------- API shapes

export interface PollResponse {
  poll: Poll;
  ballotCount: number;
  /** Ballots in this poll that carried a verified Primus identity attestation. */
  verifiedBallotCount: number;
  results: IrvResult;
  /** Latest host-sealed Primus zkTLS attestation of the tally, when one exists. */
  resultAttestation: ResultAttestationView | null;
}

export interface PollListResponse {
  polls: PollSummary[];
}

/** Public snapshot served at GET /api/polls/:id/receipt and attested by result seals. */
export interface PollReceipt {
  kind: "quorum.poll-receipt.v1";
  generatedAt: string;
  poll: Poll;
  ballotCount: number;
  verifiedBallotCount: number;
  winnerLabel: string | null;
  results: IrvResult;
}

export interface CreatePollInput {
  title: string;
  description: string;
  options: string[];
}

export interface CreatePollResponse extends PollResponse {
  /** Returned once at creation; Quorum only stores its hash. */
  adminToken: string;
}

export interface BallotResponse {
  ballot: BallotView | null;
}

export interface CastBallotInput {
  rankings: string[];
  /** Optional Primus identity attestation issued by POST /api/polls/:id/verify-identity. */
  attestation?: PrimusAttestation;
}

export interface CastBallotResponse {
  ballot: BallotView;
  results: IrvResult;
  ballotCount: number;
  verifiedBallotCount: number;
}

// ------------------------------------------------------- Primus zkTLS shapes

export type PrimusMode = "primus-network" | "local";

/** A request as it appears inside a Primus attestation (all fields stringified). */
export interface PrimusNetworkRequest {
  url: string;
  header: string;
  method: string;
  body: string;
}

export interface PrimusResponseResolve {
  keyName: string;
  parseType: string;
  parsePath: string;
}

export interface PrimusAttestorRef {
  attestorAddr: string;
  url: string;
}

/**
 * Primus zkTLS attestation in the shape produced by `@primuslabs/zktls-core-sdk`
 * (and expected by its Solidity verifier). `reponseResolve` keeps Primus's
 * original spelling because it is part of the signed data.
 */
export interface PrimusAttestation {
  recipient: string;
  request: PrimusNetworkRequest;
  reponseResolve: PrimusResponseResolve[];
  /** JSON string of the revealed response fields: { [keyName]: value }. */
  data: string;
  /** JSON string of conditions, grouped per request (see AttConditionItem[][]). */
  attConditions: string;
  /** Unix epoch milliseconds recorded by the attestor. */
  timestamp: number;
  additionParams: string;
  signatures: string[];
  requestid?: string;
  attestors?: PrimusAttestorRef[];
}

export interface PrimusChecks {
  structure: boolean;
  signature: boolean;
  trustedSigner: boolean;
  conditions: boolean;
}

export type PrimusSignerKind = "primus-network" | "local" | "unknown";

export interface PrimusVerification {
  valid: boolean;
  signer: string | null;
  signerKind: PrimusSignerKind;
  checks: PrimusChecks;
  problems: string[];
}

export interface PrimusModeInfo {
  mode: PrimusMode;
  /** Human label, e.g. "Local Primus-format attestor (demo)". */
  modeLabel: string;
  attestorAddress: string;
  /** Why a Primus Network attempt fell back to the local attestor, if it did. */
  fallbackReason: string | null;
}

export interface VerifiedIdentity {
  provider: "github";
  login: string;
}

export interface IdentityAttestationResponse extends PrimusModeInfo {
  identity: { provider: "github"; login: string; id: number };
  attestation: PrimusAttestation;
  verification: PrimusVerification;
}

export interface ResultAttestationSummary {
  pollId: string;
  ballotCount: number;
  verifiedBallotCount: number;
  outcome: IrvOutcome;
  winnerId: string | null;
  winnerLabel: string | null;
}

export interface ResultAttestationView extends PrimusModeInfo {
  attestation: PrimusAttestation;
  verification: PrimusVerification;
  attestedAt: string;
  summary: ResultAttestationSummary;
}

export type SealResultResponse = ResultAttestationView;

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    field?: string;
  };
}
