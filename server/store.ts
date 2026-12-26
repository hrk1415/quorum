/**
 * File-backed poll store. Everything lives in one JSON document held in
 * memory and written synchronously with an atomic temp-file rename, which is
 * plenty for a small team poll and keeps the operational surface tiny.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tallyIrv } from "../src/lib/irv";
import type {
  BallotView,
  IrvResult,
  Poll,
  PollResponse,
  PollStatus,
  PollSummary,
  PrimusAttestation,
  PrimusMode,
  VerifiedIdentity,
} from "../src/lib/types";
import { seedPolls } from "./seed";

/** Optional proof attached to a stored ballot when the voter verified an identity. */
export interface StoredVerifiedIdentity extends VerifiedIdentity {
  /** Poll-scoped SHA-256 of the verified provider id; used to block duplicate identities. */
  identityHash: string;
}

/** A result attestation exactly as sealed, before verification is recomputed on read. */
export interface StoredResultAttestation {
  attestation: PrimusAttestation;
  mode: PrimusMode;
  modeLabel: string;
  attestorAddress: string;
  fallbackReason: string | null;
  attestedAt: string;
}

export interface StoredPoll extends Poll {
  /** SHA-256 of the host token, bound to this poll id. */
  adminHash: string;
  resultAttestation?: StoredResultAttestation;
}

export interface StoredBallot {
  id: string;
  pollId: string;
  /** SHA-256 of the voter token, bound to this poll id. The raw token is never stored. */
  voterHash: string;
  rankings: string[];
  createdAt: string;
  verified?: StoredVerifiedIdentity;
}

/** Poll state as read straight from the store; the API adds attestation checks. */
export type PollSnapshot = Omit<PollResponse, "resultAttestation"> & {
  resultAttestation: StoredResultAttestation | null;
};

interface StoreData {
  version: 1;
  polls: StoredPoll[];
  ballots: StoredBallot[];
}

export interface StoreOptions {
  /** Seed the demo polls when the data file does not exist yet. Default true. */
  seed?: boolean;
  /** Injectable clock for tests. */
  now?: () => Date;
}

const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const CODE_LENGTH = 6;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Poll-scoped voter hash: the same browser token can't be correlated across polls. */
export function hashVoterToken(pollId: string, token: string): string {
  return sha256(`quorum:voter:${pollId}:${token}`);
}

/** Poll-scoped host hash. */
export function hashAdminToken(pollId: string, token: string): string {
  return sha256(`quorum:admin:${pollId}:${token}`);
}

/** Fresh, unguessable host key handed out once when a poll is created. */
export function newAdminToken(): string {
  return randomBytes(24).toString("base64url");
}

function newBallotId(): string {
  return randomBytes(12).toString("hex");
}

function newPollCode(existing: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    if (!existing.has(code)) return code;
  }
  throw new Error("Could not allocate a unique poll code");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStoreData(value: unknown): value is StoreData {
  if (!isRecord(value)) return false;
  if (value.version !== 1) return false;
  if (!Array.isArray(value.polls) || !Array.isArray(value.ballots)) return false;
  return value.polls.every(
    (poll) =>
      isRecord(poll) &&
      typeof poll.id === "string" &&
      typeof poll.title === "string" &&
      typeof poll.description === "string" &&
      typeof poll.status === "string" &&
      typeof poll.createdAt === "string" &&
      typeof poll.adminHash === "string" &&
      Array.isArray(poll.options) &&
      poll.options.every(
        (option) => isRecord(option) && typeof option.id === "string" && typeof option.label === "string",
      ),
  ) && value.ballots.every(
    (ballot) =>
      isRecord(ballot) &&
      typeof ballot.id === "string" &&
      typeof ballot.pollId === "string" &&
      typeof ballot.voterHash === "string" &&
      typeof ballot.createdAt === "string" &&
      Array.isArray(ballot.rankings) &&
      ballot.rankings.every((id) => typeof id === "string"),
  );
}

export function publicPoll(poll: StoredPoll): Poll {
  return {
    id: poll.id,
    title: poll.title,
    description: poll.description,
    options: poll.options.map((option) => ({ id: option.id, label: option.label })),
    status: poll.status,
    createdAt: poll.createdAt,
  };
}

function publicBallot(ballot: StoredBallot): BallotView {
  const view: BallotView = { rankings: [...ballot.rankings], createdAt: ballot.createdAt };
  if (ballot.verified) {
    view.verified = { provider: ballot.verified.provider, login: ballot.verified.login };
  }
  return view;
}

export interface NewPollData {
  title: string;
  description: string;
  options: string[];
}

export class PollStore {
  readonly dataFile: string;
  private readonly seedOnCreate: boolean;
  private readonly clock: () => Date;
  private data: StoreData;

  constructor(dataFile: string, options: StoreOptions = {}) {
    this.dataFile = dataFile;
    this.seedOnCreate = options.seed ?? true;
    this.clock = options.now ?? (() => new Date());
    this.data = { version: 1, polls: [], ballots: [] };
    this.load();
  }

  private load(): void {
    if (existsSync(this.dataFile)) {
      const raw = readFileSync(this.dataFile, "utf8");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error(`Quorum data file is not valid JSON: ${this.dataFile}`);
      }
      if (!isStoreData(parsed)) {
        throw new Error(`Quorum data file has an unexpected shape: ${this.dataFile}`);
      }
      this.data = parsed;
      return;
    }

    if (this.seedOnCreate) this.seedDemo();
    this.persist();
  }

  private seedDemo(): void {
    const now = this.clock();
    for (const seeded of seedPolls(now)) {
      const poll: StoredPoll = {
        id: seeded.id,
        title: seeded.title,
        description: seeded.description,
        options: seeded.options.map((label, index) => ({ id: `o${index + 1}`, label })),
        status: seeded.status,
        createdAt: seeded.createdAt,
        adminHash: hashAdminToken(seeded.id, randomBytes(24).toString("hex")),
      };
      this.data.polls.push(poll);
      seeded.ballots.forEach((rankings, index) => {
        this.data.ballots.push({
          id: newBallotId(),
          pollId: poll.id,
          voterHash: hashVoterToken(poll.id, `seed-ballot:${seeded.id}:${index + 1}`),
          rankings: [...rankings],
          createdAt: seeded.createdAt,
        });
      });
    }
  }

  private persist(): void {
    const dir = path.dirname(this.dataFile);
    mkdirSync(dir, { recursive: true });
    const temp = `${this.dataFile}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(temp, `${JSON.stringify(this.data, null, 2)}\n`, "utf8");
    renameSync(temp, this.dataFile);
  }

  private findStored(id: string): StoredPoll | undefined {
    return this.data.polls.find((poll) => poll.id === id);
  }

  // ------------------------------------------------------------------ reads

  listPolls(): PollSummary[] {
    const counts = new Map<string, number>();
    for (const ballot of this.data.ballots) {
      counts.set(ballot.pollId, (counts.get(ballot.pollId) ?? 0) + 1);
    }
    return this.data.polls
      .map((poll) => ({
        id: poll.id,
        title: poll.title,
        description: poll.description,
        optionCount: poll.options.length,
        ballotCount: counts.get(poll.id) ?? 0,
        status: poll.status,
        createdAt: poll.createdAt,
      }))
      .sort((a, b) => {
        const byDate = b.createdAt.localeCompare(a.createdAt);
        return byDate !== 0 ? byDate : a.id.localeCompare(b.id);
      });
  }

  getPoll(id: string): Poll | null {
    const poll = this.findStored(id);
    return poll ? publicPoll(poll) : null;
  }

  getBallots(pollId: string): StoredBallot[] {
    return this.data.ballots.filter((ballot) => ballot.pollId === pollId);
  }

  ballotCount(pollId: string): number {
    return this.data.ballots.reduce((total, ballot) => total + (ballot.pollId === pollId ? 1 : 0), 0);
  }

  /** Ballots on this poll that carried a verified identity attestation. */
  verifiedBallotCount(pollId: string): number {
    return this.data.ballots.reduce(
      (total, ballot) => total + (ballot.pollId === pollId && ballot.verified ? 1 : 0),
      0,
    );
  }

  /** Has a verified ballot already claimed this poll-scoped identity? */
  hasVerifiedIdentity(pollId: string, identityHash: string): boolean {
    return this.data.ballots.some(
      (ballot) =>
        ballot.pollId === pollId && ballot.verified?.identityHash === identityHash,
    );
  }

  results(poll: Poll): IrvResult {
    return tallyIrv(poll.options, this.getBallots(poll.id).map((ballot) => ballot.rankings));
  }

  /** Poll plus its live count, or null when the poll doesn't exist. */
  getPollResponse(id: string): PollSnapshot | null {
    const stored = this.findStored(id);
    if (!stored) return null;
    const poll = publicPoll(stored);
    const ballots = this.getBallots(id);
    return {
      poll,
      ballotCount: ballots.length,
      verifiedBallotCount: ballots.reduce((total, ballot) => total + (ballot.verified ? 1 : 0), 0),
      results: tallyIrv(poll.options, ballots.map((ballot) => ballot.rankings)),
      resultAttestation: stored.resultAttestation ?? null,
    };
  }

  findBallot(pollId: string, voterHash: string): BallotView | null {
    const ballot = this.data.ballots.find(
      (item) => item.pollId === pollId && item.voterHash === voterHash,
    );
    return ballot ? publicBallot(ballot) : null;
  }

  verifyAdmin(pollId: string, adminToken: string): boolean {
    const poll = this.findStored(pollId);
    if (!poll) return false;
    const expected = Buffer.from(poll.adminHash, "hex");
    const actual = Buffer.from(hashAdminToken(pollId, adminToken), "hex");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  // ----------------------------------------------------------------- writes

  createPoll(input: NewPollData, adminToken: string): Poll {
    const existing = new Set(this.data.polls.map((poll) => poll.id));
    const id = newPollCode(existing);
    const poll: StoredPoll = {
      id,
      title: input.title,
      description: input.description,
      options: input.options.map((label, index) => ({ id: `o${index + 1}`, label })),
      status: "open",
      createdAt: this.clock().toISOString(),
      adminHash: hashAdminToken(id, adminToken),
    };
    this.data.polls.push(poll);
    this.persist();
    return publicPoll(poll);
  }

  setPollStatus(id: string, status: PollStatus): Poll | null {
    const poll = this.findStored(id);
    if (!poll) return null;
    if (poll.status !== status) {
      poll.status = status;
      this.persist();
    }
    return publicPoll(poll);
  }

  addBallot(
    pollId: string,
    voterHash: string,
    rankings: readonly string[],
    verified?: StoredVerifiedIdentity,
  ): BallotView {
    const poll = this.findStored(pollId);
    if (!poll) throw new Error(`Unknown poll: ${pollId}`);
    const duplicate = this.data.ballots.some(
      (ballot) => ballot.pollId === pollId && ballot.voterHash === voterHash,
    );
    if (duplicate) throw new Error("Duplicate ballot for this voter token");
    const createdAt = this.clock().toISOString();
    const stored: StoredBallot = {
      id: newBallotId(),
      pollId,
      voterHash,
      rankings: [...rankings],
      createdAt,
      ...(verified ? { verified: { ...verified } } : {}),
    };
    this.data.ballots.push(stored);
    this.persist();
    return publicBallot(stored);
  }

  /** Save (or clear) the host-sealed result attestation for a poll. */
  setResultAttestation(pollId: string, record: StoredResultAttestation | null): boolean {
    const poll = this.findStored(pollId);
    if (!poll) return false;
    if (record) poll.resultAttestation = record;
    else delete poll.resultAttestation;
    this.persist();
    return true;
  }
}
