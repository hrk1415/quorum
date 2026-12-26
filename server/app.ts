/**
 * Quorum HTTP API + static host for the built client. `createApp` takes its
 * store and static folder as arguments so tests can run against temp files.
 */
import express, { type NextFunction, type Request, type Response } from "express";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type {
  ApiErrorBody,
  CreatePollResponse,
  IdentityAttestationResponse,
  IrvOutcome,
  IrvResult,
  Poll,
  PollReceipt,
  PollResponse,
  PollStatus,
  PrimusAttestation,
  PrimusResponseResolve,
  ResultAttestationView,
} from "../src/lib/types";
import {
  AttestorError,
  PrimusService,
  addressFromSeed,
  createPrimusServiceFromEnv,
  type AttestOutcome,
} from "./primus";
import { createBallotCommitment } from "./confidential";
import {
  hashVoterToken,
  newAdminToken,
  PollStore,
  type PollSnapshot,
  type StoredResultAttestation,
  type StoredVerifiedIdentity,
} from "./store";

const TITLE_MIN = 3;
const TITLE_MAX = 90;
const DESCRIPTION_MAX = 280;
const OPTIONS_MIN = 2;
const OPTIONS_MAX = 12;
const OPTION_LABEL_MAX = 60;

/** Voter tokens are generated client-side; host tokens are base64url from the server. */
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{8,128}$/;

/** How long an identity attestation may wait before it is too old to cast with. */
const IDENTITY_TTL_MS = 15 * 60 * 1000;
const FUTURE_SKEW_MS = 2 * 60 * 1000;
/** GitHub logins: 1-39 chars, alphanumeric or single hyphens, no leading/trailing hyphen. */
const GITHUB_LOGIN = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/;
const DEFAULT_GITHUB_API = "https://api.github.com";

const RECEIPT_RESOLVES: PrimusResponseResolve[] = [
  { keyName: "pollId", parseType: "json", parsePath: "$.poll.id" },
  { keyName: "status", parseType: "json", parsePath: "$.poll.status" },
  { keyName: "ballotCount", parseType: "json", parsePath: "$.ballotCount" },
  { keyName: "verifiedBallotCount", parseType: "json", parsePath: "$.verifiedBallotCount" },
  { keyName: "outcome", parseType: "json", parsePath: "$.results.outcome" },
  { keyName: "winnerId", parseType: "json", parsePath: "$.results.winnerId" },
  { keyName: "winnerLabel", parseType: "json", parsePath: "$.winnerLabel" },
];

export interface AppOptions {
  store: PollStore;
  /** Folder containing the built client (index.html + assets). Omit for API-only. */
  distDir?: string | null;
  /** Primus zkTLS attestor service. Defaults to env configuration (scope "quorum"). */
  primus?: PrimusService;
  /** Clock used for attestation freshness checks. */
  now?: () => number;
  /** Public base URL of this server (used when attesting the result receipt URL). */
  publicBaseUrl?: string;
  /** Base URL of the GitHub-compatible API used for identity attestations. */
  githubApiBase?: string;
}

type Failure = {
  ok: false;
  status: number;
  code: string;
  message: string;
  field?: string;
};

function fail(res: Response, status: number, code: string, message: string, field?: string): void {
  const body: ApiErrorBody = { error: field ? { code, message, field } : { code, message } };
  res.status(status).json(body);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function readToken(req: Request, header: string): string | null {
  const raw = req.header(header);
  if (typeof raw !== "string") return null;
  const token = raw.trim();
  return TOKEN_PATTERN.test(token) ? token : null;
}

function validateCreate(body: unknown): { ok: true; value: { title: string; description: string; options: string[] } } | Failure {
  if (!isRecord(body)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_body",
      message: "Send a JSON object with a title, a description and a list of options.",
    };
  }

  if (typeof body.title !== "string") {
    return {
      ok: false,
      status: 400,
      code: "invalid_title",
      message: `Give the poll a title between ${TITLE_MIN} and ${TITLE_MAX} characters.`,
      field: "title",
    };
  }
  const title = collapse(body.title);
  if (title.length < TITLE_MIN || title.length > TITLE_MAX) {
    return {
      ok: false,
      status: 400,
      code: "invalid_title",
      message: `The title needs to be between ${TITLE_MIN} and ${TITLE_MAX} characters.`,
      field: "title",
    };
  }

  let description = "";
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== "string") {
      return {
        ok: false,
        status: 400,
        code: "invalid_description",
        message: `Keep the description as text, ${DESCRIPTION_MAX} characters or fewer.`,
        field: "description",
      };
    }
    description = collapse(body.description);
    if (description.length > DESCRIPTION_MAX) {
      return {
        ok: false,
        status: 400,
        code: "invalid_description",
        message: `The description is too long — keep it to ${DESCRIPTION_MAX} characters or fewer.`,
        field: "description",
      };
    }
  }

  if (!Array.isArray(body.options)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_options",
      message: `Add between ${OPTIONS_MIN} and ${OPTIONS_MAX} options.`,
      field: "options",
    };
  }
  if (body.options.length < OPTIONS_MIN || body.options.length > OPTIONS_MAX) {
    return {
      ok: false,
      status: 400,
      code: "invalid_options",
      message: `A poll needs between ${OPTIONS_MIN} and ${OPTIONS_MAX} options.`,
      field: "options",
    };
  }

  const options: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < body.options.length; index++) {
    const raw = body.options[index];
    if (typeof raw !== "string") {
      return {
        ok: false,
        status: 400,
        code: "invalid_options",
        message: `Option ${index + 1} has to be text.`,
        field: "options",
      };
    }
    const label = collapse(raw);
    if (!label) {
      return {
        ok: false,
        status: 400,
        code: "invalid_options",
        message: `Option ${index + 1} is empty. Fill it in or remove it.`,
        field: "options",
      };
    }
    if (label.length > OPTION_LABEL_MAX) {
      return {
        ok: false,
        status: 400,
        code: "invalid_options",
        message: `Option ${index + 1} is too long — keep each option to ${OPTION_LABEL_MAX} characters or fewer.`,
        field: "options",
      };
    }
    const key = label.toLowerCase();
    if (seen.has(key)) {
      return {
        ok: false,
        status: 400,
        code: "duplicate_option",
        message: `"${label}" appears more than once. Every option needs a distinct name.`,
        field: "options",
      };
    }
    seen.add(key);
    options.push(label);
  }

  return { ok: true, value: { title, description, options } };
}

function validateRankings(raw: unknown, optionIds: readonly string[]): { ok: true; value: string[] } | Failure {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "invalid_rankings",
      message: "Rank at least one option before casting your ballot.",
      field: "rankings",
    };
  }
  const known = new Set(optionIds);
  const seen = new Set<string>();
  const rankings: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !known.has(item)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_rankings",
        message: "That ballot mentions something that isn't an option on this poll.",
        field: "rankings",
      };
    }
    if (seen.has(item)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_rankings",
        message: "An option can only appear once on a ballot.",
        field: "rankings",
      };
    }
    seen.add(item);
    rankings.push(item);
  }
  return { ok: true, value: rankings };
}

// ------------------------------------------------------------- Primus helpers

/** Attestation recipient bound to one browser token on one poll. */
function voterRecipient(pollId: string, token: string): string {
  return addressFromSeed(`quorum:voter-recipient:v1:${pollId}:${token}`);
}

function identityHashFor(provider: string, id: number): string {
  return createHash("sha256").update(`quorum:identity:${provider}:${id}`).digest("hex");
}

function parseAttestationData(attestation: PrimusAttestation): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(attestation.data);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function winnerLabelFor(poll: Poll, results: IrvResult): string | null {
  if (!results.winnerId) return null;
  return poll.options.find((option) => option.id === results.winnerId)?.label ?? null;
}

function buildReceipt(snapshot: PollSnapshot, nowMs: number): PollReceipt {
  return {
    kind: "quorum.poll-receipt.v1",
    generatedAt: new Date(nowMs).toISOString(),
    poll: snapshot.poll,
    ballotCount: snapshot.ballotCount,
    verifiedBallotCount: snapshot.verifiedBallotCount,
    winnerLabel: winnerLabelFor(snapshot.poll, snapshot.results),
    results: snapshot.results,
  };
}

function toCount(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isInteger(number) && number >= 0 ? number : 0;
}

const IRV_OUTCOMES: readonly IrvOutcome[] = ["winner", "tie", "exhausted", "no-ballots"];

/** Re-verify a stored seal and rebuild its typed view for API responses. */
function presentResultAttestation(
  primus: PrimusService,
  stored: StoredResultAttestation,
): ResultAttestationView {
  const data = parseAttestationData(stored.attestation) ?? {};
  const outcome = IRV_OUTCOMES.includes(data.outcome as IrvOutcome)
    ? (data.outcome as IrvOutcome)
    : "no-ballots";
  return {
    attestation: stored.attestation,
    verification: primus.verify(stored.attestation),
    mode: stored.mode,
    modeLabel: stored.modeLabel,
    attestorAddress: stored.attestorAddress,
    fallbackReason: stored.fallbackReason,
    attestedAt: stored.attestedAt,
    summary: {
      pollId: typeof data.pollId === "string" ? data.pollId : "",
      ballotCount: toCount(data.ballotCount),
      verifiedBallotCount: toCount(data.verifiedBallotCount),
      outcome,
      winnerId: typeof data.winnerId === "string" ? data.winnerId : null,
      winnerLabel: typeof data.winnerLabel === "string" ? data.winnerLabel : null,
    },
  };
}

function presentSnapshot(primus: PrimusService, snapshot: PollSnapshot): PollResponse {
  return {
    ...snapshot,
    resultAttestation: snapshot.resultAttestation
      ? presentResultAttestation(primus, snapshot.resultAttestation)
      : null,
  };
}

/** Map attestor failures to clear API errors that never expose stack traces. */
function respondAttestorError(res: Response, error: unknown, handle?: string): void {
  if (error instanceof AttestorError) {
    if (error.code === "upstream_not_found" || error.upstreamStatus === 404) {
      fail(
        res,
        404,
        "profile_not_found",
        handle
          ? `GitHub has no public profile named @${handle}. Check the spelling and try again.`
          : "The requested profile wasn't found upstream.",
      );
      return;
    }
    if (error.code === "primus_not_configured" || error.code === "primus_network_failed") {
      fail(res, 503, error.code, error.message);
      return;
    }
    if (error.code === "invalid_request") {
      fail(res, 400, "invalid_request", error.message);
      return;
    }
    if (
      error.code === "upstream_unreachable" ||
      error.code === "upstream_timeout" ||
      error.code === "upstream_error" ||
      error.upstreamStatus !== undefined
    ) {
      fail(
        res,
        502,
        "upstream_unavailable",
        `The identity provider could not be reached${handle ? ` for @${handle}` : ""}. Try again, or cast a regular ballot.`,
      );
      return;
    }
    fail(
      res,
      502,
      "verification_failed",
      "The Primus attestation could not be completed. Please try again.",
    );
    return;
  }
  console.error("Quorum Primus error:", error);
  fail(res, 500, "internal_error", "Something went wrong while creating the attestation.");
}

export function createApp({
  store,
  distDir,
  primus: providedPrimus,
  now: providedNow,
  publicBaseUrl: providedBaseUrl,
  githubApiBase: providedGithubApiBase,
}: AppOptions): express.Express {
  const app = express();
  const primus = providedPrimus ?? createPrimusServiceFromEnv("quorum");
  const now = providedNow ?? (() => Date.now());
  const githubApiBase = (providedGithubApiBase ?? process.env.QUORUM_GITHUB_API ?? DEFAULT_GITHUB_API).replace(/\/+$/, "");
  const configuredBaseUrl = (providedBaseUrl ?? process.env.QUORUM_PUBLIC_URL ?? process.env.PRIMUS_PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));

  /**
   * Check a ballot's identity attestation from scratch: signature, trusted
   * attestor, recipient binding, purpose binding, data shape, freshness and
   * one-identity-per-poll uniqueness.
   */
  function checkBallotAttestation(
    raw: unknown,
    pollId: string,
    token: string,
  ): { ok: true; value: StoredVerifiedIdentity } | Failure {
    const attestation = raw as PrimusAttestation;
    const verification = primus.verify(attestation);
    if (!verification.valid) {
      return {
        ok: false,
        status: 400,
        code: "invalid_attestation",
        message: "The Primus attestation on this ballot could not be verified. Verify your account again and re-cast.",
      };
    }
    if (attestation.recipient.toLowerCase() !== voterRecipient(pollId, token).toLowerCase()) {
      return {
        ok: false,
        status: 400,
        code: "attestation_mismatch",
        message: "That attestation was issued for a different voter. Verify your account again to bind it to this browser.",
      };
    }

    let addition: unknown;
    try {
      addition = JSON.parse(attestation.additionParams);
    } catch {
      addition = null;
    }
    if (
      !isRecord(addition) ||
      addition.app !== "quorum" ||
      addition.purpose !== "voter-identity" ||
      addition.provider !== "github" ||
      addition.pollId !== pollId
    ) {
      return {
        ok: false,
        status: 400,
        code: "attestation_mismatch",
        message: "That attestation was issued for a different purpose or poll. Verify your GitHub account on this poll to get a fresh one.",
      };
    }

    const data = parseAttestationData(attestation);
    const login = data?.login;
    const githubId = data?.id;
    if (
      typeof login !== "string" ||
      !GITHUB_LOGIN.test(login) ||
      typeof githubId !== "number" ||
      !Number.isInteger(githubId) ||
      githubId <= 0
    ) {
      return {
        ok: false,
        status: 400,
        code: "invalid_attestation",
        message: "That attestation doesn't contain a GitHub login and numeric account id.",
      };
    }

    let requestUrl: URL;
    let expectedBase: URL;
    try {
      requestUrl = new URL(attestation.request.url);
      expectedBase = new URL(githubApiBase);
    } catch {
      return {
        ok: false,
        status: 400,
        code: "invalid_attestation",
        message: "The attestation's request URL is malformed.",
      };
    }
    const basePath = expectedBase.pathname.replace(/\/+$/, "");
    let decodedPath = requestUrl.pathname;
    try {
      decodedPath = decodeURIComponent(requestUrl.pathname);
    } catch {
      // Keep the raw path when it isn't valid percent-encoding.
    }
    const expectedPath = `${basePath}/users/${login.toLowerCase()}`;
    if (
      requestUrl.origin !== expectedBase.origin ||
      attestation.request.method !== "GET" ||
      decodedPath.toLowerCase() !== expectedPath.toLowerCase()
    ) {
      return {
        ok: false,
        status: 400,
        code: "invalid_attestation",
        message: "That attestation wasn't issued for a GitHub profile lookup.",
      };
    }

    const nowMs = now();
    if (attestation.timestamp > nowMs + FUTURE_SKEW_MS || nowMs - attestation.timestamp > IDENTITY_TTL_MS) {
      return {
        ok: false,
        status: 400,
        code: "attestation_expired",
        message: "That identity attestation has expired. Verify your GitHub account again to cast a verified ballot.",
      };
    }

    const identityHash = identityHashFor("github", githubId);
    if (store.hasVerifiedIdentity(pollId, identityHash)) {
      return {
        ok: false,
        status: 409,
        code: "identity_in_use",
        message: "That GitHub account is already tied to a verified ballot in this poll. Each GitHub account can verify one ballot per poll.",
      };
    }
    return { ok: true, value: { provider: "github", login, identityHash } };
  }

  // ---------------------------------------------------------------- API

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/primus/status", (_req, res) => {
    res.json(primus.status());
  });

  app.get("/api/polls", (_req, res) => {
    res.json({ polls: store.listPolls() });
  });

  app.post("/api/polls", (req, res) => {
    const checked = validateCreate(req.body);
    if (!checked.ok) {
      fail(res, checked.status, checked.code, checked.message, checked.field);
      return;
    }
    const adminToken = newAdminToken();
    const poll = store.createPoll(checked.value, adminToken);
    const snapshot = store.getPollResponse(poll.id);
    if (!snapshot) {
      fail(res, 500, "internal_error", "The poll was created but could not be read back.");
      return;
    }
    const body: CreatePollResponse = { ...presentSnapshot(primus, snapshot), adminToken };
    res.status(201).json(body);
  });

  app.get("/api/polls/:id", (req, res) => {
    const snapshot = store.getPollResponse(req.params.id);
    if (!snapshot) {
      fail(res, 404, "poll_not_found", "That poll doesn't exist. Check the link or head back to all polls.");
      return;
    }
    res.json(presentSnapshot(primus, snapshot));
  });

  /** Publicly readable tally receipt; this is the document result seals attest. */
  app.get("/api/polls/:id/receipt", (req, res) => {
    const snapshot = store.getPollResponse(req.params.id);
    if (!snapshot) {
      fail(res, 404, "poll_not_found", "That poll doesn't exist. Check the link or head back to all polls.");
      return;
    }
    res.json(buildReceipt(snapshot, now()));
  });

  app.get("/api/polls/:id/ballot", (req, res) => {
    const token = readToken(req, "x-voter-token");
    if (!token) {
      fail(res, 400, "voter_token_required", "A valid voter token is needed to look up your ballot.");
      return;
    }
    const id = req.params.id;
    if (!store.getPoll(id)) {
      fail(res, 404, "poll_not_found", "That poll doesn't exist. Check the link or head back to all polls.");
      return;
    }
    const ballot = store.findBallot(id, hashVoterToken(id, token));
    res.json({ ballot });
  });

  /**
   * Issue an identity attestation for this browser on this poll. The attestor
   * fetches the public GitHub profile (via Primus Network when configured, or
   * the bundled local Primus-format attestor otherwise) and signs a proof that
   * the returned fields matched the request.
   */
  app.post("/api/polls/:id/verify-identity", async (req, res) => {
    const id = req.params.id;
    const poll = store.getPoll(id);
    if (!poll) {
      fail(res, 404, "poll_not_found", "That poll doesn't exist. Check the link or head back to all polls.");
      return;
    }
    if (poll.status !== "open") {
      fail(res, 403, "poll_closed", "Voting on this poll is closed.");
      return;
    }
    const token = readToken(req, "x-voter-token");
    if (!token) {
      fail(res, 400, "voter_token_required", "A valid voter token is needed to verify an identity for a ballot.");
      return;
    }
    if (store.findBallot(id, hashVoterToken(id, token))) {
      fail(res, 409, "already_voted", "This browser has already voted in this poll. Each browser gets one ballot.");
      return;
    }

    const body = isRecord(req.body) ? req.body : {};
    const provider = body.provider === undefined ? "github" : body.provider;
    if (provider !== "github") {
      fail(res, 400, "unsupported_provider", 'GitHub is the identity provider wired up for this demo (provider: "github").', "provider");
      return;
    }
    const handle = typeof body.handle === "string" ? body.handle.trim().replace(/^@/, "") : "";
    if (!GITHUB_LOGIN.test(handle)) {
      fail(
        res,
        400,
        "invalid_handle",
        "Enter a GitHub username: letters, numbers and single hyphens, up to 39 characters.",
        "handle",
      );
      return;
    }

    const profileUrl = `${githubApiBase}/users/${encodeURIComponent(handle)}`;
    let outcome: AttestOutcome;
    try {
      outcome = await primus.attest({
        request: {
          url: profileUrl,
          method: "GET",
          headers: {
            accept: "application/vnd.github+json",
            "user-agent": "Quorum-Primus-Demo",
          },
        },
        resolves: [
          { keyName: "login", parseType: "json", parsePath: "$.login" },
          { keyName: "id", parseType: "json", parsePath: "$.id" },
        ],
        conditions: [[{ field: "login", op: "!=", value: "" }]],
        recipient: voterRecipient(id, token),
        additionParams: { app: "quorum", purpose: "voter-identity", provider: "github", pollId: id },
      });
    } catch (error) {
      respondAttestorError(res, error, handle);
      return;
    }

    const data = parseAttestationData(outcome.attestation);
    const login = data && typeof data.login === "string" ? data.login : null;
    const githubId =
      data && typeof data.id === "number" && Number.isInteger(data.id) && data.id > 0 ? data.id : null;
    if (!login || !githubId || login.toLowerCase() !== handle.toLowerCase()) {
      fail(
        res,
        502,
        "verification_failed",
        "The attestation didn't contain the GitHub profile that was requested. Please try again.",
      );
      return;
    }
    const identityHash = identityHashFor("github", githubId);
    if (store.hasVerifiedIdentity(id, identityHash)) {
      fail(
        res,
        409,
        "identity_in_use",
        "That GitHub account is already tied to a verified ballot in this poll. Each GitHub account can verify one ballot per poll.",
      );
      return;
    }

    const payload: IdentityAttestationResponse = {
      identity: { provider: "github", login, id: githubId },
      attestation: outcome.attestation,
      verification: outcome.verification,
      mode: outcome.mode,
      modeLabel: outcome.modeLabel,
      attestorAddress: outcome.attestorAddress,
      fallbackReason: outcome.fallbackReason,
    };
    res.json(payload);
  });

  app.post("/api/polls/:id/ballots", (req, res) => {
    const id = req.params.id;
    const poll = store.getPoll(id);
    if (!poll) {
      fail(res, 404, "poll_not_found", "That poll doesn't exist. Check the link or head back to all polls.");
      return;
    }
    const token = readToken(req, "x-voter-token");
    if (!token) {
      fail(res, 400, "voter_token_required", "A valid voter token is needed to cast a ballot.");
      return;
    }
    if (poll.status !== "open") {
      fail(res, 403, "poll_closed", "Voting on this poll is closed.");
      return;
    }
    const body = isRecord(req.body) ? req.body : {};
    const checked = validateRankings(
      body.rankings,
      poll.options.map((option) => option.id),
    );
    if (!checked.ok) {
      fail(res, checked.status, checked.code, checked.message, checked.field);
      return;
    }
    const voterHash = hashVoterToken(id, token);
    if (store.findBallot(id, voterHash)) {
      fail(res, 409, "already_voted", "This browser has already voted in this poll. Only one ballot is counted per voter.");
      return;
    }

    let verified: StoredVerifiedIdentity | undefined;
    if (body.attestation !== undefined && body.attestation !== null) {
      const proof = checkBallotAttestation(body.attestation, id, token);
      if (!proof.ok) {
        fail(res, proof.status, proof.code, proof.message);
        return;
      }
      verified = proof.value;
    }

    const ballot = store.addBallot(id, voterHash, checked.value, verified);
    const snapshot = store.getPollResponse(id);
    if (!snapshot) {
      fail(res, 500, "internal_error", "The ballot was saved but the count could not be read back.");
      return;
    }
    res.status(201).json({
      ballot,
      results: snapshot.results,
      ballotCount: snapshot.ballotCount,
      verifiedBallotCount: snapshot.verifiedBallotCount,
    });
  });

  app.patch("/api/polls/:id", (req, res) => {
    const id = req.params.id;
    const poll = store.getPoll(id);
    if (!poll) {
      fail(res, 404, "poll_not_found", "That poll doesn't exist. Check the link or head back to all polls.");
      return;
    }
    const adminToken = req.header("x-admin-token");
    if (typeof adminToken !== "string" || !adminToken.trim()) {
      fail(res, 401, "admin_required", "Only the host who created this poll can change its status.");
      return;
    }
    if (!TOKEN_PATTERN.test(adminToken.trim()) || !store.verifyAdmin(id, adminToken.trim())) {
      fail(res, 403, "forbidden", "That host key doesn't match this poll.");
      return;
    }
    const status = isRecord(req.body) ? req.body.status : undefined;
    if (status !== "open" && status !== "closed") {
      fail(res, 400, "invalid_status", 'Send a status of either "open" or "closed".', "status");
      return;
    }
    store.setPollStatus(id, status as PollStatus);
    const snapshot = store.getPollResponse(id);
    if (!snapshot) {
      fail(res, 500, "internal_error", "The poll was updated but could not be read back.");
      return;
    }
    const body: PollResponse = presentSnapshot(primus, snapshot);
    res.json(body);
  });

  /**
   * Host-only: seal the closed poll's tally with a Primus zkTLS attestation.
   * The attestor fetches this server's own public receipt endpoint and signs
   * the fields it returned (poll id, status, counts, outcome, winner).
   */
  app.post("/api/polls/:id/result-attestation", async (req, res) => {
    const id = req.params.id;
    const poll = store.getPoll(id);
    if (!poll) {
      fail(res, 404, "poll_not_found", "That poll doesn't exist. Check the link or head back to all polls.");
      return;
    }
    const adminToken = req.header("x-admin-token");
    if (typeof adminToken !== "string" || !adminToken.trim()) {
      fail(res, 401, "admin_required", "Only the host who created this poll can seal its result.");
      return;
    }
    if (!TOKEN_PATTERN.test(adminToken.trim()) || !store.verifyAdmin(id, adminToken.trim())) {
      fail(res, 403, "forbidden", "That host key doesn't match this poll.");
      return;
    }
    if (poll.status !== "closed") {
      fail(res, 409, "poll_open", "Close the poll before sealing its result.");
      return;
    }

    const host = req.get("host");
    const baseUrl = configuredBaseUrl || (host ? `${req.protocol}://${host}` : "");
    if (!baseUrl) {
      fail(res, 500, "internal_error", "The server could not work out its public receipt URL.");
      return;
    }
    const receiptUrl = `${baseUrl}/api/polls/${encodeURIComponent(id)}/receipt`;

    let outcome: AttestOutcome;
    try {
      outcome = await primus.attest({
        request: { url: receiptUrl, method: "GET", headers: { accept: "application/json" } },
        resolves: RECEIPT_RESOLVES,
        conditions: [
          [
            { field: "pollId", op: "!=", value: "" },
            { field: "status", op: "=", value: "closed" },
          ],
        ],
        recipient: addressFromSeed(`quorum:result-recipient:v1:${id}`),
        additionParams: { app: "quorum", purpose: "result-attestation", pollId: id },
      });
    } catch (error) {
      respondAttestorError(res, error);
      return;
    }

    const data = parseAttestationData(outcome.attestation);
    if (!outcome.verification.valid || !data || data.pollId !== id || data.status !== "closed") {
      fail(
        res,
        502,
        "verification_failed",
        "The sealed receipt didn't match this poll. Check the poll state and try again.",
      );
      return;
    }

    const record: StoredResultAttestation = {
      attestation: outcome.attestation,
      mode: outcome.mode,
      modeLabel: outcome.modeLabel,
      attestorAddress: outcome.attestorAddress,
      fallbackReason: outcome.fallbackReason,
      attestedAt: new Date(now()).toISOString(),
    };
    store.setResultAttestation(id, record);
    res.status(201).json(presentResultAttestation(primus, record));
  });

  app.get("/api/primus/client-config", (_req, res) => {
    res.json({
      sdk: "@primuslabs/zktls-js-sdk",
      attMode: primus.attMode,
      targetHost: "api.github.com",
    });
  });

  app.post("/api/polls/:id/confidential-commit", (req, res) => {
    const id = String(req.params.id ?? "").trim();
    const ranking = Array.isArray(req.body?.ranking)
      ? (req.body.ranking as unknown[]).filter((x): x is string => typeof x === "string")
      : null;
    if (!id || !ranking || ranking.length === 0) {
      fail(res, 400, "invalid_request", "Poll id and non-empty ranking array are required.");
      return;
    }
    res.status(201).json(createBallotCommitment(id, ranking));
  });

  app.use("/api", (_req, res) => {
    fail(res, 404, "not_found", "Unknown API route.");
  });

  // ------------------------------------------------------- Static client

  if (distDir) {
    const indexFile = path.join(distDir, "index.html");
    if (existsSync(indexFile)) {
      app.use(express.static(distDir, { index: false }));
      // SPA fallback: every other GET renders the client, which handles /poll/:id.
      app.use((req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") {
          next();
          return;
        }
        res.sendFile(indexFile);
      });
    }
  }

  app.use((_req, res) => {
    fail(res, 404, "not_found", "Not found.");
  });

  // ---------------------------------------------------------- Error handler

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const details = typeof err === "object" && err !== null ? (err as { type?: unknown; status?: unknown }) : {};
    if (details.type === "entity.too.large" || details.status === 413) {
      fail(res, 413, "payload_too_large", "That request is too large.");
      return;
    }
    if (details.type === "entity.parse.failed") {
      fail(res, 400, "invalid_json", "The request body wasn't valid JSON.");
      return;
    }
    console.error("Quorum API error:", err);
    fail(res, 500, "internal_error", "Something went wrong on the server. Please try again.");
  });

  return app;
}
