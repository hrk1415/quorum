import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../server/app";
import { PrimusService, encodeAttestation } from "../server/primus";
import { PollStore } from "../server/store";
import type {
  ApiErrorBody,
  BallotResponse,
  CastBallotResponse,
  CreatePollResponse,
  IdentityAttestationResponse,
  PollReceipt,
  PollResponse,
  PollStatus,
  PrimusAttestation,
  SealResultResponse,
} from "../src/lib/types";

const GITHUB_PROFILES: Record<string, { login: string; id: number }> = {
  octocat: { login: "octocat", id: 583231 },
  taken: { login: "taken", id: 4242 },
};

let fixtureServer: Server;
let fixtureBase: string;

let tmpDir: string;
let dataFile: string;
let store: PollStore;
let primus: PrimusService;
let server: Server;
let baseUrl: string;
let clock: number;
const now = () => clock;

interface CallOptions {
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
}

async function api<T = unknown>(
  method: string,
  pathname: string,
  options: CallOptions = {},
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { Accept: "application/json", ...(options.headers ?? {}) };
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    headers["Content-Type"] = "application/json";
    body = options.rawBody;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${baseUrl}${pathname}`, { method, headers, body });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}

function errorOf(body: unknown): ApiErrorBody["error"] {
  return (body as ApiErrorBody).error;
}

function expectError(
  res: { status: number; body: unknown },
  status: number,
  code: string,
  field?: string,
): ApiErrorBody["error"] {
  expect(res.status).toBe(status);
  const error = errorOf(res.body);
  expect(error.code).toBe(code);
  expect(typeof error.message).toBe("string");
  expect(error.message.length).toBeGreaterThan(3);
  if (field) expect(error.field).toBe(field);
  else expect("field" in error).toBe(false);
  return error;
}

const voter = (token: string) => ({ "x-voter-token": token });
const host = (token: string) => ({ "x-admin-token": token });

async function makePoll(title = "Friday lunch"): Promise<CreatePollResponse> {
  const res = await api<CreatePollResponse>("POST", "/api/polls", {
    body: { title, description: "Pick one.", options: ["Tacos", "Sushi", "Dosa"] },
  });
  expect(res.status).toBe(201);
  return res.body;
}

function verifyIdentity(pollId: string, token: string, handle: unknown, provider: string | undefined = "github") {
  return api<IdentityAttestationResponse>("POST", `/api/polls/${pollId}/verify-identity`, {
    headers: voter(token),
    body: { provider, handle },
  });
}

function cast(pollId: string, token: string, rankings: string[], attestation?: unknown) {
  return api<CastBallotResponse>("POST", `/api/polls/${pollId}/ballots`, {
    headers: voter(token),
    body: attestation === undefined ? { rankings } : { rankings, attestation },
  });
}

async function closePoll(pollId: string, adminToken: string) {
  return api<PollResponse>("PATCH", `/api/polls/${pollId}`, {
    headers: host(adminToken),
    body: { status: "closed" },
  });
}

async function seal(pollId: string, token: string) {
  return api<SealResultResponse>("POST", `/api/polls/${pollId}/result-attestation`, {
    headers: host(token),
  });
}

beforeAll(async () => {
  fixtureServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const match = url.pathname.match(/^\/users\/([^/]+)$/);
    if (!match) {
      send(404, { message: "Not Found" });
      return;
    }
    const handle = decodeURIComponent(match[1].toLowerCase());
    if (handle === "limited") {
      send(403, { message: "API rate limit exceeded" });
      return;
    }
    if (handle === "broken") {
      send(500, { message: "Server error" });
      return;
    }
    const profile = GITHUB_PROFILES[handle];
    if (!profile) {
      send(404, { message: "Not Found" });
      return;
    }
    send(200, { ...profile, name: "Fixture user", email: null });
  });
  await new Promise<void>((resolve) => fixtureServer.listen(0, "127.0.0.1", () => resolve()));
  fixtureBase = `http://127.0.0.1:${(fixtureServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    fixtureServer.close(() => resolve());
    fixtureServer.closeAllConnections();
  });
});

beforeEach(async () => {
  clock = 1_700_000_000_000;
  tmpDir = mkdtempSync(path.join(tmpdir(), "quorum-primus-"));
  dataFile = path.join(tmpDir, "quorum.json");
  store = new PollStore(dataFile, { seed: false, now: () => new Date(clock) });
  primus = new PrimusService({ scope: "quorum", now, timeoutMs: 10_000 });
  const app = createApp({ store, primus, now, githubApiBase: fixtureBase });
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await primus.close();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("Primus status", () => {
  it("reports the local attestor and the PADO network addresses", async () => {
    const res = await api<ReturnType<PrimusService["status"]>>("GET", "/api/primus/status");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      scope: "quorum",
      networkConfigured: false,
      strict: false,
      localAttestorAddress: primus.localAddress,
      padoAddress: "0x5Ed3176045F68617B0958a61ac1868875C98C14d",
      fallbackReason: expect.stringMatching(/PRIMUS_APP_ID/),
    });
  });
});

describe("verified ballots with Primus zkTLS identity attestations", () => {
  it("issues an attestation for a GitHub profile and accepts a verified ballot", async () => {
    const created = await makePoll();
    const id = created.poll.id;

    const verified = await verifyIdentity(id, "voter-token-aaaa", "OctoCat");
    expect(verified.status).toBe(200);
    const proof = verified.body;
    expect(proof.identity).toEqual({ provider: "github", login: "octocat", id: 583231 });
    expect(proof.verification.valid).toBe(true);
    expect(proof.verification.signer).toBe(primus.localAddress);
    expect(proof.verification.signerKind).toBe("local");
    expect(proof.verification.checks).toEqual({
      structure: true,
      signature: true,
      trustedSigner: true,
      conditions: true,
    });
    expect(proof.mode).toBe("local");
    expect(proof.modeLabel).toMatch(/Local Primus-format attestor/);
    expect(proof.attestorAddress).toBe(primus.localAddress);
    expect(proof.fallbackReason).toMatch(/PRIMUS_APP_ID/);
    expect(proof.attestation.request).toMatchObject({
      url: `${fixtureBase}/users/OctoCat`,
      method: "GET",
      body: "",
    });
    expect(JSON.parse(proof.attestation.additionParams)).toEqual({
      app: "quorum",
      purpose: "voter-identity",
      provider: "github",
      pollId: id,
    });
    expect(JSON.parse(proof.attestation.data)).toEqual({ login: "octocat", id: 583231 });
    expect(proof.attestation.attConditions).toBe(
      JSON.stringify([[{ field: "login", op: "!=", value: "" }]]),
    );
    expect(proof.attestation.signatures).toHaveLength(1);

    const castRes = await cast(id, "voter-token-aaaa", ["o2", "o1"], proof.attestation);
    expect(castRes.status).toBe(201);
    expect(castRes.body.ballot.verified).toEqual({ provider: "github", login: "octocat" });
    expect(castRes.body.ballotCount).toBe(1);
    expect(castRes.body.verifiedBallotCount).toBe(1);
    expect(castRes.body.results.winnerId).toBe("o2");

    // A second browser cannot reuse the same GitHub account on this poll.
    expectError(
      await verifyIdentity(id, "voter-token-bbbb", "octocat"),
      409,
      "identity_in_use",
    );
    // A different account can verify, and plain unverified ballots still work.
    const other = await verifyIdentity(id, "voter-token-bbbb", "taken");
    expect(other.status).toBe(200);
    expect(other.body.identity.login).toBe("taken");
    expect(other.body.attestation.recipient).not.toBe(proof.attestation.recipient);
    expect((await cast(id, "voter-token-bbbb", ["o3"], other.body.attestation)).status).toBe(201);
    const plain = await cast(id, "voter-token-cccc", ["o3", "o1"]);
    expect(plain.status).toBe(201);
    expect(plain.body.ballot.verified).toBeUndefined();
    expect(plain.body.ballotCount).toBe(3);
    expect(plain.body.verifiedBallotCount).toBe(2);

    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.ballotCount).toBe(3);
    expect(snapshot.body.verifiedBallotCount).toBe(2);
    const mine = await api<BallotResponse>("GET", `/api/polls/${id}/ballot`, {
      headers: voter("voter-token-aaaa"),
    });
    expect(mine.body.ballot?.verified).toEqual({ provider: "github", login: "octocat" });

    // Verified identities are poll-scoped: the same account is fresh on another poll.
    const second = await makePoll("Second poll");
    expect((await verifyIdentity(second.poll.id, "voter-token-bbbb", "taken")).status).toBe(200);
  });

  it("validates handles, providers, poll state and voter tokens", async () => {
    const created = await makePoll();
    const id = created.poll.id;

    const unknown = await verifyIdentity("missing", "voter-token-aaaa", "octocat");
    expectError(unknown, 404, "poll_not_found");

    const anonymous = await api("POST", `/api/polls/${id}/verify-identity`, {
      body: { provider: "github", handle: "octocat" },
    });
    expectError(anonymous, 400, "voter_token_required");

    for (const bad of ["", "   ", "@@", "-octo", "octo-", "octo--cat", "octo cat", "a".repeat(40), "üser", 42]) {
      const res = await verifyIdentity(id, "voter-token-aaaa", bad);
      expectError(res, 400, "invalid_handle", "handle");
    }

    const provider = await verifyIdentity(id, "voter-token-aaaa", "octocat", "twitter");
    expectError(provider, 400, "unsupported_provider", "provider");

    // A leading @ is accepted and stripped.
    const atHandle = await verifyIdentity(id, "voter-token-aaaa", "@octocat");
    expect(atHandle.status).toBe(200);
    expect(atHandle.body.identity.login).toBe("octocat");

    // Voted browsers can't ask for another identity attestation.
    expect((await cast(id, "voter-token-dddd", ["o1"])).status).toBe(201);
    expectError(await verifyIdentity(id, "voter-token-dddd", "taken"), 409, "already_voted");

    // Closed polls don't issue attestations.
    await closePoll(id, created.adminToken);
    expectError(await verifyIdentity(id, "voter-token-eeee", "taken"), 403, "poll_closed");
  });

  it("maps GitHub failures to clear upstream errors", async () => {
    const created = await makePoll();
    const id = created.poll.id;

    const missing = await verifyIdentity(id, "voter-token-aaaa", "ghost");
    const missingError = expectError(missing, 404, "profile_not_found");
    expect(missingError.message).toContain("@ghost");

    expectError(await verifyIdentity(id, "voter-token-aaaa", "limited"), 502, "upstream_unavailable");
    expectError(await verifyIdentity(id, "voter-token-aaaa", "broken"), 502, "upstream_unavailable");

    // Nothing was counted and the voter can still vote normally.
    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.ballotCount).toBe(0);
    expect((await cast(id, "voter-token-aaaa", ["o1"])).status).toBe(201);
  });

  it("re-verifies every attestation at ballot time and blocks tampering and replay", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    const proof = (await verifyIdentity(id, "voter-token-aaaa", "octocat")).body.attestation;

    const garbage = await cast(id, "voter-token-aaaa", ["o1"], "not-an-attestation");
    expectError(garbage, 400, "invalid_attestation");
    const empty = await cast(id, "voter-token-aaaa", ["o1"], {});
    expectError(empty, 400, "invalid_attestation");

    // Editing the revealed data invalidates the signature.
    const tampered = { ...proof, data: JSON.stringify({ login: "taken", id: 4242 }) };
    const tamperedRes = await cast(id, "voter-token-aaaa", ["o1"], tampered);
    expectError(tamperedRes, 400, "invalid_attestation");
    expect(encodeAttestation(tampered)).not.toBe(encodeAttestation(proof));

    // Attestations are bound to the browser token they were issued to.
    const stolen = await cast(id, "voter-token-bbbb", ["o1"], proof);
    expectError(stolen, 400, "attestation_mismatch");
    console.info("stolen recipient check passed");

    // …and to the poll they were issued for.
    const second = await makePoll("Another poll");
    const crossPoll = await cast(second.poll.id, "voter-token-aaaa", ["o1"], proof);
    expectError(crossPoll, 400, "attestation_mismatch");

    // After all those rejections, the real ballot still goes through.
    const ok = await cast(id, "voter-token-aaaa", ["o1"], proof);
    expect(ok.status).toBe(201);
    expect(ok.body.ballot.verified).toEqual({ provider: "github", login: "octocat" });
  });

  it("expires stale proofs and refuses future-dated ones", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    const stale = (await verifyIdentity(id, "voter-token-aaaa", "octocat")).body.attestation;

    clock += 16 * 60 * 1000;
    const expired = await cast(id, "voter-token-aaaa", ["o1"], stale);
    expectError(expired, 400, "attestation_expired");

    // Fresh verification works at the new time.
    const fresh = (await verifyIdentity(id, "voter-token-aaaa", "octocat")).body.attestation;
    expect(fresh.timestamp).toBe(clock);
    clock -= 3 * 60 * 1000;
    expectError(await cast(id, "voter-token-aaaa", ["o1"], fresh), 400, "attestation_expired");
    clock += 3 * 60 * 1000;
    expect((await cast(id, "voter-token-aaaa", ["o1"], fresh)).status).toBe(201);
  });

  it("lets two browsers verify the same account up front but only the first ballot counts", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    const first = (await verifyIdentity(id, "voter-token-aaaa", "octocat")).body.attestation;
    const second = (await verifyIdentity(id, "voter-token-bbbb", "octocat")).body.attestation;
    expect(second.recipient).not.toBe(first.recipient);

    expect((await cast(id, "voter-token-aaaa", ["o1"], first)).status).toBe(201);
    expectError(await cast(id, "voter-token-bbbb", ["o2"], second), 409, "identity_in_use");
    // The rejected browser can still cast an ordinary unverified ballot.
    const plain = await cast(id, "voter-token-bbbb", ["o2"]);
    expect(plain.status).toBe(201);
    expect(plain.body.ballot.verified).toBeUndefined();
  });

  it("ignores client-supplied verified flags and never stores raw tokens", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    const res = await api<CastBallotResponse>("POST", `/api/polls/${id}/ballots`, {
      headers: voter("voter-token-aaaa"),
      body: {
        rankings: ["o1"],
        verified: { provider: "github", login: "octocat" },
        attestation: null,
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.ballot.verified).toBeUndefined();
    expect(res.body.verifiedBallotCount).toBe(0);

    const proof = (await verifyIdentity(id, "voter-token-bbbb", "octocat")).body;
    expect((await cast(id, "voter-token-bbbb", ["o2"], proof.attestation)).status).toBe(201);
    const raw = readFileSync(dataFile, "utf8");
    expect(raw).not.toContain("voter-token-bbbb");
    expect(raw).not.toContain(proof.attestation.signatures[0]);
    const parsed = JSON.parse(raw) as { ballots: Array<Record<string, unknown>> };
    const verified = parsed.ballots.find((ballot) => ballot.verified) as {
      verified: { provider: string; login: string; identityHash: string };
    };
    expect(verified.verified.provider).toBe("github");
    expect(verified.verified.login).toBe("octocat");
    expect(verified.verified.identityHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("attested poll results", () => {
  it("lets only the host seal a closed poll and re-verifies the stored seal on every read", async () => {
    const created = await makePoll("Where should we go?");
    const id = created.poll.id;
    const proof = (await verifyIdentity(id, "voter-token-aaaa", "octocat")).body.attestation;
    expect((await cast(id, "voter-token-aaaa", ["o2", "o1"], proof)).status).toBe(201);
    expect((await cast(id, "voter-token-bbbb", ["o2"])).status).toBe(201);

    expectError(await api("POST", `/api/polls/${id}/result-attestation`), 401, "admin_required");
    expectError(await seal(id, "wrong-host-token-000000"), 403, "forbidden");
    expectError(await seal("missing", created.adminToken), 404, "poll_not_found");
    expectError(await seal(id, created.adminToken), 409, "poll_open");

    const closed = await closePoll(id, created.adminToken);
    expect(closed.status).toBe(200);
    expect(closed.body.poll.status).toBe("closed");

    const sealed = await seal(id, created.adminToken);
    expect(sealed.status).toBe(201);
    const sealView = sealed.body;
    expect(sealView.verification.valid).toBe(true);
    expect(sealView.verification.signer).toBe(primus.localAddress);
    expect(sealView.verification.signerKind).toBe("local");
    expect(sealView.mode).toBe("local");
    expect(sealView.modeLabel).toMatch(/Local Primus-format attestor/);
    expect(sealView.attestorAddress).toBe(primus.localAddress);
    expect(sealView.fallbackReason).toMatch(/PRIMUS_APP_ID/);
    expect(sealView.attestedAt).toBe(new Date(clock).toISOString());
    expect(sealView.attestation.request).toMatchObject({
      url: `${baseUrl}/api/polls/${id}/receipt`,
      method: "GET",
      body: "",
    });
    expect(JSON.parse(sealView.attestation.additionParams)).toEqual({
      app: "quorum",
      purpose: "result-attestation",
      pollId: id,
    });
    expect(sealView.attestation.attConditions).toBe(
      JSON.stringify([[{ field: "pollId", op: "!=", value: "" }, { field: "status", op: "=", value: "closed" }]]),
    );
    expect(sealView.summary).toEqual({
      pollId: id,
      ballotCount: 2,
      verifiedBallotCount: 1,
      outcome: "winner",
      winnerId: "o2",
      winnerLabel: "Sushi",
    });
    const revealed = JSON.parse(sealView.attestation.data) as Record<string, unknown>;
    expect(revealed).toMatchObject({
      pollId: id,
      status: "closed",
      ballotCount: 2,
      verifiedBallotCount: 1,
      outcome: "winner",
      winnerId: "o2",
      winnerLabel: "Sushi",
    });

    // The public receipt is readable without any token and matches the seal.
    const receipt = await api<PollReceipt>("GET", `/api/polls/${id}/receipt`);
    expect(receipt.status).toBe(200);
    expect(receipt.body).toMatchObject({
      kind: "quorum.poll-receipt.v1",
      poll: { id, status: "closed" },
      ballotCount: 2,
      verifiedBallotCount: 1,
      winnerLabel: "Sushi",
    });
    expectError(await api("GET", "/api/polls/missing/receipt"), 404, "poll_not_found");

    // GET poll returns the persisted seal, verified again on read.
    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.resultAttestation).toEqual(sealView);

    const reloaded = new PollStore(dataFile, { seed: false });
    const stored = reloaded.getPollResponse(id)?.resultAttestation;
    expect(stored?.mode).toBe("local");
    expect(stored?.attestation.signatures).toEqual(sealView.attestation.signatures);
    const otherVerifier = new PrimusService({ scope: "quorum", now });
    expect(otherVerifier.verify(stored!.attestation).valid).toBe(true);

    // A tampered seal on disk fails verification instead of being trusted.
    store.setResultAttestation(id, {
      ...stored!,
      attestation: {
        ...stored!.attestation,
        data: JSON.stringify({ ...revealed, ballotCount: 999, winnerLabel: "Tacos" }),
      },
    });
    const tampered = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(tampered.body.resultAttestation?.verification.valid).toBe(false);
    expect(tampered.body.resultAttestation?.verification.signerKind).toBe("unknown");
    expect(tampered.body.resultAttestation?.verification.checks.signature).toBe(true);
    expect(tampered.body.resultAttestation?.verification.checks.trustedSigner).toBe(false);
  });

  it("keeps the sealed snapshot stable until the host seals again", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    expect((await cast(id, "voter-token-aaaa", ["o1"])).status).toBe(201);
    await closePoll(id, created.adminToken);
    const firstSeal = (await seal(id, created.adminToken)).body;
    expect(firstSeal.summary.ballotCount).toBe(1);

    // Reopen, add a ballot that changes the winner, close again.
    const reopened = await api<PollResponse>("PATCH", `/api/polls/${id}`, {
      headers: host(created.adminToken),
      body: { status: "open" as PollStatus },
    });
    expect(reopened.status).toBe(200);
    expect((await cast(id, "voter-token-bbbb", ["o3"])).status).toBe(201);
    expect((await cast(id, "voter-token-cccc", ["o3"])).status).toBe(201);
    await closePoll(id, created.adminToken);

    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.ballotCount).toBe(3);
    expect(snapshot.body.results.winnerId).toBe("o3");
    expect(snapshot.body.resultAttestation?.summary).toMatchObject({
      ballotCount: 1,
      winnerId: "o1",
      winnerLabel: "Tacos",
    });
    expect(snapshot.body.resultAttestation?.verification.valid).toBe(true);

    const secondSeal = (await seal(id, created.adminToken)).body;
    expect(secondSeal.summary).toMatchObject({
      ballotCount: 3,
      verifiedBallotCount: 0,
      winnerId: "o3",
      winnerLabel: "Dosa",
    });
    expect(secondSeal.attestation.signatures[0]).not.toBe(firstSeal.attestation.signatures[0]);
    expect(secondSeal.verification.valid).toBe(true);

    const after = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(after.body.resultAttestation?.summary.winnerLabel).toBe("Dosa");
    expect(after.body.resultAttestation?.summary.ballotCount).toBe(3);
  });

  it("still works for the seeded demo and books polls", async () => {
    const seededStore = new PollStore(path.join(tmpDir, "seeded.json"), {
      seed: true,
      now: () => new Date("2026-12-24T12:00:00.000Z"),
    });
    const seededApp = createApp({ store: seededStore, primus, now, githubApiBase: fixtureBase });
    const seededServer = await new Promise<Server>((resolve) => {
      const listening = seededApp.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const seededBase = `http://127.0.0.1:${(seededServer.address() as AddressInfo).port}`;
    try {
      const booksRes = await fetch(`${seededBase}/api/polls/books`, {
        headers: { Accept: "application/json" },
      });
      expect(booksRes.status).toBe(200);
      const seeded = (await booksRes.json()) as PollResponse;
      expect(seeded.poll.status).toBe("closed");
      expect(seeded.verifiedBallotCount).toBe(0);
      expect(seeded.resultAttestation).toBeNull();
      expect(seededStore.getPollResponse("books")?.verifiedBallotCount).toBe(0);

      const castRes = await fetch(`${seededBase}/api/polls/demo/ballots`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...voter("voter-token-aaaa"),
        },
        body: JSON.stringify({ rankings: ["o1"] }),
      });
      expect(castRes.status).toBe(201);
    } finally {
      await new Promise<void>((resolve) => {
        seededServer.close(() => resolve());
        seededServer.closeAllConnections?.();
      });
    }
  });
});

// Keep TypeScript honest about the exact attestation shape used in casts above.
const _typeCheck: PrimusAttestation | null = null;
void _typeCheck;
