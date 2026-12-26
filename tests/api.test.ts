import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../server/app";
import { PollStore, hashAdminToken, hashVoterToken } from "../server/store";
import { tallyIrv } from "../src/lib/irv";
import type {
  ApiErrorBody,
  BallotResponse,
  CastBallotResponse,
  CreatePollInput,
  CreatePollResponse,
  PollListResponse,
  PollResponse,
} from "../src/lib/types";

let tmpDir: string;
let dataFile: string;
let store: PollStore;
let server: Server;
let baseUrl: string;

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
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(baseUrl + pathname, { method, headers, body });
  const text = await response.text();
  let parsed: unknown = text;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      // keep raw text for diagnostics
    }
  } else {
    parsed = null;
  }
  return { status: response.status, body: parsed as T };
}

const voter = (token: string) => ({ "x-voter-token": token });
const hostHeader = (token: string) => ({ "x-admin-token": token });

function errorBody(body: unknown): ApiErrorBody["error"] {
  return (body as ApiErrorBody).error;
}

function expectError(
  res: { status: number; body: unknown },
  status: number,
  code: string,
  field?: string,
): ApiErrorBody["error"] {
  expect(res.status).toBe(status);
  const error = errorBody(res.body);
  expect(error.code).toBe(code);
  expect(typeof error.message).toBe("string");
  expect(error.message.length).toBeGreaterThan(3);
  if (field) expect(error.field).toBe(field);
  else expect("field" in error).toBe(false);
  return error;
}

const defaultInput: CreatePollInput = {
  title: "Friday lunch",
  description: "Pick one place for the team.",
  options: ["Tacos", "Sushi", "Dosa"],
};

async function makePoll(overrides: Partial<CreatePollInput> = {}): Promise<CreatePollResponse> {
  const res = await api<CreatePollResponse>("POST", "/api/polls", {
    body: { ...defaultInput, ...overrides },
  });
  expect(res.status).toBe(201);
  return res.body;
}

async function cast(pollId: string, token: string, rankings: string[]) {
  return api<CastBallotResponse>("POST", `/api/polls/${pollId}/ballots`, {
    headers: voter(token),
    body: { rankings },
  });
}

beforeEach(async () => {
  tmpDir = mkdtempSync(path.join(tmpdir(), "quorum-api-"));
  dataFile = path.join(tmpDir, "quorum.json");
  store = new PollStore(dataFile, { seed: false });
  const app = createApp({ store });
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("basics and error handling", () => {
  it("answers the health check and starts with an empty list", async () => {
    const health = await api<{ ok: boolean }>("GET", "/api/health");
    expect(health).toEqual({ status: 200, body: { ok: true } });

    const list = await api<PollListResponse>("GET", "/api/polls");
    expect(list).toEqual({ status: 200, body: { polls: [] } });
  });

  it("returns JSON 404s for unknown API routes", async () => {
    const get = await api("GET", "/api/nope");
    expectError(get, 404, "not_found");
    const post = await api("POST", "/api/nothing/here", { body: {} });
    expectError(post, 404, "not_found");
  });

  it("turns malformed JSON into a 400 and oversized bodies into a 413", async () => {
    expectError(
      await api("POST", "/api/polls", { rawBody: '{"title": "broken"' }),
      400,
      "invalid_json",
    );
    expectError(
      await api("PATCH", "/api/polls/demo", {
        rawBody: "{nope",
        headers: hostHeader("host-token-1234567890"),
      }),
      400,
      "invalid_json",
    );
    expectError(
      await api("POST", "/api/polls", { rawBody: JSON.stringify({ title: "x".repeat(40_000) }) }),
      413,
      "payload_too_large",
    );
  });

  it("returns a JSON 404 for non-API routes when no client build is attached", async () => {
    expectError(await api("GET", "/"), 404, "not_found");
    expectError(await api("GET", "/poll/demo"), 404, "not_found");
  });
});

describe("creating polls", () => {
  it("creates a poll with a short code, trimmed fields and a host token", async () => {
    const created = await makePoll({
      title: "  Friday   lunch   plans ",
      description: "  Pick   one  ",
      options: ["  Tacos  ", "Sushi\nbar", "Dosa"],
    });

    expect(created.poll.id).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{6}$/);
    expect(created.poll.id).not.toMatch(/[ilo01]/);
    expect(created.poll.title).toBe("Friday lunch plans");
    expect(created.poll.description).toBe("Pick one");
    expect(created.poll.status).toBe("open");
    expect(created.poll.options).toEqual([
      { id: "o1", label: "Tacos" },
      { id: "o2", label: "Sushi bar" },
      { id: "o3", label: "Dosa" },
    ]);
    expect(Number.isNaN(Date.parse(created.poll.createdAt))).toBe(false);
    expect(created.ballotCount).toBe(0);
    expect(created.results).toEqual({
      outcome: "no-ballots",
      winnerId: null,
      tiedIds: [],
      rounds: [],
      totalBallots: 0,
    });
    expect(created.adminToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(JSON.stringify(created)).not.toMatch(/adminHash|voterHash/);
  });

  it("defaults a missing description to an empty string", async () => {
    const res = await api<CreatePollResponse>("POST", "/api/polls", {
      body: { title: "Book pick", options: ["A", "B"] },
    });
    expect(res.status).toBe(201);
    expect(res.body.poll.description).toBe("");
  });

  it("allocates unique poll codes", async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 10; i++) ids.add((await makePoll({ title: `Poll number ${i}` })).poll.id);
    expect(ids.size).toBe(10);
  });

  it("lists polls with live ballot counts and no private fields", async () => {
    const first = await makePoll({ title: "Lunch spot" });
    const second = await makePoll({ title: "Offsite city", options: ["Lisbon", "Kyoto", "Oslo", "Lima"] });
    expect((await cast(first.poll.id, "voter-token-aaaa", ["o1"])).status).toBe(201);
    expect((await cast(first.poll.id, "voter-token-bbbb", ["o2", "o1"])).status).toBe(201);

    const res = await api<PollListResponse>("GET", "/api/polls");
    expect(res.status).toBe(200);
    expect(res.body.polls).toHaveLength(2);
    const summary = res.body.polls.find((poll) => poll.id === first.poll.id)!;
    expect(summary).toEqual({
      id: first.poll.id,
      title: "Lunch spot",
      description: defaultInput.description,
      optionCount: 3,
      ballotCount: 2,
      status: "open",
      createdAt: first.poll.createdAt,
    });
    const other = res.body.polls.find((poll) => poll.id === second.poll.id)!;
    expect(other.optionCount).toBe(4);
    expect(other.ballotCount).toBe(0);
    expect(JSON.stringify(res.body)).not.toMatch(/adminToken|adminHash|voterHash|"options"/);
  });

  const invalidCases: Array<{ name: string; body: unknown; code: string; field?: string }> = [
    { name: "a body that is an array", body: [], code: "invalid_body" },
    { name: "a missing body", body: undefined, code: "invalid_body" },
    { name: "a non-string title", body: { title: 42, options: ["A", "B"] }, code: "invalid_title", field: "title" },
    { name: "a title that is too short", body: { title: "  a  ", options: ["A", "B"] }, code: "invalid_title", field: "title" },
    { name: "a title over 90 characters", body: { title: "x".repeat(91), options: ["A", "B"] }, code: "invalid_title", field: "title" },
    {
      name: "a non-string description",
      body: { title: "Lunch", description: 42, options: ["A", "B"] },
      code: "invalid_description",
      field: "description",
    },
    {
      name: "a description over 280 characters",
      body: { title: "Lunch", description: "d".repeat(281), options: ["A", "B"] },
      code: "invalid_description",
      field: "description",
    },
    { name: "options that aren't an array", body: { title: "Lunch", options: "A,B" }, code: "invalid_options", field: "options" },
    { name: "a single option", body: { title: "Lunch", options: ["A"] }, code: "invalid_options", field: "options" },
    {
      name: "thirteen options",
      body: { title: "Lunch", options: Array.from({ length: 13 }, (_, i) => `Option ${i}`) },
      code: "invalid_options",
      field: "options",
    },
    { name: "a blank option", body: { title: "Lunch", options: ["A", "   "] }, code: "invalid_options", field: "options" },
    { name: "a non-string option", body: { title: "Lunch", options: ["A", null] }, code: "invalid_options", field: "options" },
    {
      name: "an option over 60 characters",
      body: { title: "Lunch", options: ["A", "y".repeat(61)] },
      code: "invalid_options",
      field: "options",
    },
    { name: "duplicate options", body: { title: "Lunch", options: ["Tacos", " tacos "] }, code: "duplicate_option", field: "options" },
    {
      name: "duplicates that only differ in spacing",
      body: { title: "Lunch", options: ["Green  tea", "green tea"] },
      code: "duplicate_option",
      field: "options",
    },
  ];

  it.each(invalidCases)("rejects $name", async (testCase) => {
    const res = await api("POST", "/api/polls", { body: testCase.body });
    expectError(res, 400, testCase.code, testCase.field);
    const list = await api<PollListResponse>("GET", "/api/polls");
    expect(list.body.polls).toHaveLength(0);
  });

  it("accepts the exact size boundaries", async () => {
    const many = Array.from({ length: 12 }, (_, i) => `Option ${i + 1}`);
    const cases: CreatePollInput[] = [
      { title: "abc", description: "", options: ["A", "B"] },
      { title: "t".repeat(90), description: "d".repeat(280), options: ["A", "B"] },
      { title: "Many options", description: "", options: many },
      { title: "Long label", description: "", options: ["o".repeat(60), "B"] },
    ];
    for (const input of cases) {
      const res = await api<CreatePollResponse>("POST", "/api/polls", { body: input });
      expect(res.status).toBe(201);
      expect(res.body.poll.options).toHaveLength(input.options.length);
    }
    const list = await api<PollListResponse>("GET", "/api/polls");
    expect(list.body.polls).toHaveLength(cases.length);
  });
});

describe("reading polls", () => {
  it("returns the poll, ballot count and live results", async () => {
    const created = await makePoll();
    const res = await api<PollResponse>("GET", `/api/polls/${created.poll.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      poll: created.poll,
      ballotCount: 0,
      verifiedBallotCount: 0,
      results: created.results,
      resultAttestation: null,
    });
  });

  it("404s for unknown polls across every poll route", async () => {
    expectError(await api("GET", "/api/polls/missing"), 404, "poll_not_found");
    expectError(await api("GET", "/api/polls/missing/ballot", { headers: voter("voter-token-aaaa") }), 404, "poll_not_found");
    expectError(
      await api("POST", "/api/polls/missing/ballots", {
        headers: voter("voter-token-aaaa"),
        body: { rankings: ["o1"] },
      }),
      404,
      "poll_not_found",
    );
    expectError(await api("PATCH", "/api/polls/missing", { body: { status: "closed" } }), 404, "poll_not_found");
  });
});

describe("ballots", () => {
  it("accepts a first ballot and immediately reflects it in the results", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    const res = await cast(id, "voter-token-aaaa", ["o2", "o1"]);
    expect(res.status).toBe(201);
    expect(res.body.ballot.rankings).toEqual(["o2", "o1"]);
    expect(Number.isNaN(Date.parse(res.body.ballot.createdAt))).toBe(false);
    expect(res.body.ballotCount).toBe(1);
    expect(res.body.results).toEqual(tallyIrv(created.poll.options, [["o2", "o1"]]));
    expect(res.body.results.outcome).toBe("winner");
    expect(res.body.results.winnerId).toBe("o2");

    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.ballotCount).toBe(1);
    expect(snapshot.body.results).toEqual(res.body.results);
  });

  it("accepts partial ballots and counts transfers across five ballots", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    const ballots: Array<[string, string[]]> = [
      ["voter-token-0001", ["o1"]],
      ["voter-token-0002", ["o1"]],
      ["voter-token-0003", ["o2", "o3"]],
      ["voter-token-0004", ["o3", "o1"]],
      ["voter-token-0005", ["o3"]],
    ];
    let last: CastBallotResponse | null = null;
    for (const [token, rankings] of ballots) {
      const res = await cast(id, token, rankings);
      expect(res.status).toBe(201);
      last = res.body;
    }
    expect(last).not.toBeNull();
    expect(last!.ballotCount).toBe(5);
    expect(last!.results).toEqual(tallyIrv(created.poll.options, ballots.map(([, rankings]) => rankings)));
    expect(last!.results.outcome).toBe("winner");
    expect(last!.results.winnerId).toBe("o3");
    expect(last!.results.rounds).toHaveLength(2);
    expect(last!.results.rounds[0].eliminatedId).toBe("o2");
    expect(last!.results.rounds[1].counts).toEqual([
      { optionId: "o3", votes: 3, share: 0.6, eliminated: false },
      { optionId: "o1", votes: 2, share: 0.4, eliminated: false },
    ]);
  });

  it("returns your own ballot only, and null before you vote", async () => {
    const created = await makePoll();
    const id = created.poll.id;

    const before = await api<BallotResponse>("GET", `/api/polls/${id}/ballot`, {
      headers: voter("voter-token-aaaa"),
    });
    expect(before.status).toBe(200);
    expect(before.body).toEqual({ ballot: null });

    expect((await cast(id, "voter-token-aaaa", ["o3", "o1"])).status).toBe(201);

    const mine = await api<BallotResponse>("GET", `/api/polls/${id}/ballot`, {
      headers: voter("voter-token-aaaa"),
    });
    expect(mine.status).toBe(200);
    expect(mine.body.ballot?.rankings).toEqual(["o3", "o1"]);

    const other = await api<BallotResponse>("GET", `/api/polls/${id}/ballot`, {
      headers: voter("voter-token-bbbb"),
    });
    expect(other.body).toEqual({ ballot: null });
  });

  it("rejects a second ballot from the same voter token", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    expect((await cast(id, "voter-token-aaaa", ["o1"])).status).toBe(201);

    const duplicate = await cast(id, "voter-token-aaaa", ["o2"]);
    expectError(duplicate, 409, "already_voted");

    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.ballotCount).toBe(1);
    expect(snapshot.body.results.winnerId).toBe("o1");

    // A different voter is still welcome.
    expect((await cast(id, "voter-token-bbbb", ["o2"])).status).toBe(201);
  });

  it("validates voter tokens on both casting and lookup", async () => {
    const created = await makePoll();
    const id = created.poll.id;

    const missing = await api("POST", `/api/polls/${id}/ballots`, { body: { rankings: ["o1"] } });
    expectError(missing, 400, "voter_token_required");

    const lookupMissing = await api("GET", `/api/polls/${id}/ballot`);
    expectError(lookupMissing, 400, "voter_token_required");

    for (const bad of ["short", "bad/token/123", "has space 12345", "a".repeat(7), "a".repeat(129)]) {
      const res = await api("POST", `/api/polls/${id}/ballots`, {
        headers: voter(bad),
        body: { rankings: ["o1"] },
      });
      expectError(res, 400, "voter_token_required");
      const lookup = await api("GET", `/api/polls/${id}/ballot`, { headers: voter(bad) });
      expectError(lookup, 400, "voter_token_required");
    }

    // Boundary lengths are accepted.
    expect((await cast(id, "a".repeat(8), ["o1"])).status).toBe(201);
    expect((await cast(id, "b".repeat(128), ["o2"])).status).toBe(201);
    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.ballotCount).toBe(2);
  });

  it("rejects malformed rankings without changing the count", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    const token = "voter-token-aaaa";

    const badBodies: unknown[] = [
      undefined,
      ["o1"],
      { rankings: "o1" },
      { rankings: [] },
      { rankings: ["o4"] },
      { rankings: ["o1", "o1"] },
      { rankings: ["o1", 3] },
      { rankings: [null] },
    ];
    for (const body of badBodies) {
      const res = await api("POST", `/api/polls/${id}/ballots`, {
        headers: voter(token),
        body,
      });
      expectError(res, 400, "invalid_rankings", "rankings");
    }

    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.ballotCount).toBe(0);
  });

  it("refuses ballots once the host closes the poll", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    expect((await cast(id, "voter-token-aaaa", ["o1"])).status).toBe(201);

    const closed = await api<PollResponse>("PATCH", `/api/polls/${id}`, {
      headers: hostHeader(created.adminToken),
      body: { status: "closed" },
    });
    expect(closed.status).toBe(200);
    expect(closed.body.poll.status).toBe("closed");

    const late = await cast(id, "voter-token-bbbb", ["o2"]);
    expectError(late, 403, "poll_closed");

    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.poll.status).toBe("closed");
    expect(snapshot.body.ballotCount).toBe(1);
  });
});

describe("host controls", () => {
  it("requires the host token to close or reopen a poll", async () => {
    const created = await makePoll();
    const id = created.poll.id;

    expectError(
      await api("PATCH", `/api/polls/${id}`, { body: { status: "closed" } }),
      401,
      "admin_required",
    );
    expectError(
      await api("PATCH", `/api/polls/${id}`, {
        headers: hostHeader("wrong-host-token-1234567890"),
        body: { status: "closed" },
      }),
      403,
      "forbidden",
    );
    expectError(
      await api("PATCH", `/api/polls/${id}`, {
        headers: hostHeader("short"),
        body: { status: "closed" },
      }),
      403,
      "forbidden",
    );

    const unchanged = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(unchanged.body.poll.status).toBe("open");
  });

  it("only lets a poll's own host token change it", async () => {
    const first = await makePoll({ title: "First poll" });
    const second = await makePoll({ title: "Second poll" });

    expectError(
      await api("PATCH", `/api/polls/${first.poll.id}`, {
        headers: hostHeader(second.adminToken),
        body: { status: "closed" },
      }),
      403,
      "forbidden",
    );
    const closed = await api<PollResponse>("PATCH", `/api/polls/${first.poll.id}`, {
      headers: hostHeader(first.adminToken),
      body: { status: "closed" },
    });
    expect(closed.status).toBe(200);
    expect(closed.body.poll.status).toBe("closed");

    const secondSnapshot = await api<PollResponse>("GET", `/api/polls/${second.poll.id}`);
    expect(secondSnapshot.body.poll.status).toBe("open");
  });

  it("rejects invalid status values", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    for (const body of [{ status: "archived" }, { status: 1 }, {}, ["closed"], undefined]) {
      const res = await api("PATCH", `/api/polls/${id}`, {
        headers: hostHeader(created.adminToken),
        body,
      });
      expectError(res, 400, "invalid_status", "status");
    }
    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.poll.status).toBe("open");
  });

  it("closes and reopens a poll while preserving ballots and results", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    expect((await cast(id, "voter-token-aaaa", ["o2", "o1"])).status).toBe(201);

    const closed = await api<PollResponse>("PATCH", `/api/polls/${id}`, {
      headers: hostHeader(created.adminToken),
      body: { status: "closed" },
    });
    expect(closed.status).toBe(200);
    expect(closed.body.poll).toEqual({ ...created.poll, status: "closed" });
    expect(closed.body.ballotCount).toBe(1);
    expect(closed.body.results.winnerId).toBe("o2");

    const reopened = await api<PollResponse>("PATCH", `/api/polls/${id}`, {
      headers: hostHeader(created.adminToken),
      body: { status: "open" },
    });
    expect(reopened.status).toBe(200);
    expect(reopened.body.poll.status).toBe("open");
    expect(reopened.body.results.winnerId).toBe("o2");

    expect((await cast(id, "voter-token-bbbb", ["o1"])).status).toBe(201);
    const snapshot = await api<PollResponse>("GET", `/api/polls/${id}`);
    expect(snapshot.body.ballotCount).toBe(2);
  });
});

describe("privacy and persistence", () => {
  it("stores only hashes of voter and host tokens", async () => {
    const created = await makePoll();
    const id = created.poll.id;
    const voterToken = "voter-token-supersecret";
    expect((await cast(id, voterToken, ["o1", "o2"])).status).toBe(201);
    const other = await makePoll({ title: "Another poll" });

    const raw = readFileSync(dataFile, "utf8");
    expect(raw).not.toContain(created.adminToken);
    expect(raw).not.toContain(other.adminToken);
    expect(raw).not.toContain(voterToken);

    const parsed = JSON.parse(raw) as {
      version: number;
      polls: Array<Record<string, unknown>>;
      ballots: Array<Record<string, unknown>>;
    };
    expect(parsed.version).toBe(1);
    const storedPoll = parsed.polls.find((poll) => poll.id === id)!;
    expect(storedPoll.adminHash).toBe(hashAdminToken(id, created.adminToken));
    expect("adminToken" in storedPoll).toBe(false);
    expect(parsed.ballots).toHaveLength(1);
    expect(parsed.ballots[0].voterHash).toBe(hashVoterToken(id, voterToken));
    expect(parsed.ballots[0].pollId).toBe(id);
    expect(parsed.ballots[0].rankings).toEqual(["o1", "o2"]);
    expect("voterToken" in parsed.ballots[0]).toBe(false);
  });

  it("survives a store reload from disk", async () => {
    const created = await makePoll({ title: "Persisted poll" });
    const id = created.poll.id;
    expect((await cast(id, "voter-token-aaaa", ["o3"])).status).toBe(201);
    expect((await cast(id, "voter-token-bbbb", ["o3", "o1"])).status).toBe(201);
    const before = await api<PollResponse>("GET", `/api/polls/${id}`);

    const reloaded = new PollStore(dataFile, { seed: false });
    expect(reloaded.listPolls()).toHaveLength(1);
    expect(reloaded.listPolls()[0].ballotCount).toBe(2);
    expect(reloaded.getPollResponse(id)).toEqual(before.body);

    // Host tokens still verify after a restart; voter tokens still resolve.
    expect(reloaded.verifyAdmin(id, created.adminToken)).toBe(true);
    expect(reloaded.verifyAdmin(id, "wrong-host-token-000000")).toBe(false);
    expect(reloaded.findBallot(id, hashVoterToken(id, "voter-token-aaaa"))?.rankings).toEqual(["o3"]);
    expect(reloaded.findBallot(id, hashVoterToken(id, "voter-token-cccc"))).toBeNull();
    expect(reloaded.addBallot.bind(reloaded, id, hashVoterToken(id, "voter-token-aaaa"), ["o1"])).toThrow(
      /Duplicate/,
    );
  });
});

describe("demo seed data", () => {
  const fixedNow = new Date("2026-12-24T12:00:00.000Z");

  it("seeds two playable demo polls only when the data file is new", () => {
    const seedFile = path.join(tmpDir, "nested", "seeded.json");
    const seeded = new PollStore(seedFile, { seed: true, now: () => fixedNow });
    expect(existsSync(seedFile)).toBe(true);

    const polls = seeded.listPolls();
    expect(polls.map((poll) => poll.id)).toEqual(["demo", "books"]);
    expect(polls[0]).toMatchObject({
      title: "Where should the next team offsite be?",
      optionCount: 4,
      ballotCount: 17,
      status: "open",
    });
    expect(polls[1]).toMatchObject({
      title: "Book club: our next read",
      optionCount: 3,
      ballotCount: 9,
      status: "closed",
    });
    expect(Date.parse(polls[0].createdAt)).toBeGreaterThan(Date.parse(polls[1].createdAt));

    const demo = seeded.getPollResponse("demo")!;
    expect(demo.poll.options.map((option) => option.label)).toEqual([
      "Lisbon",
      "Kyoto",
      "Reykjavík",
      "Cape Town",
    ]);
    expect(demo.results.outcome).toBe("winner");
    expect(demo.results.winnerId).toBe("o1");
    expect(demo.results.rounds).toHaveLength(3);

    const books = seeded.getPollResponse("books")!;
    expect(books.poll.status).toBe("closed");
    expect(books.results.winnerId).toBe("o1");
    expect(books.results.rounds).toHaveLength(2);

    // Reopening the same file must not duplicate the seed data.
    const again = new PollStore(seedFile, { seed: true, now: () => new Date("2027-01-01T00:00:00.000Z") });
    expect(again.listPolls()).toHaveLength(2);
    expect(again.ballotCount("demo")).toBe(17);
    expect(again.ballotCount("books")).toBe(9);

    // Seeded polls have no recoverable host token.
    expect(again.verifyAdmin("demo", "seed-ballot:demo:1")).toBe(false);
    for (let i = 1; i <= 10; i++) {
      expect(again.verifyAdmin("demo", `seed:${i}`)).toBe(false);
    }
  });

  it("does not seed over an existing data file, even an empty one", () => {
    const emptyFile = path.join(tmpDir, "empty.json");
    const empty = new PollStore(emptyFile, { seed: false });
    expect(empty.listPolls()).toEqual([]);
    expect(JSON.parse(readFileSync(emptyFile, "utf8"))).toEqual({ version: 1, polls: [], ballots: [] });

    const notSeeded = new PollStore(emptyFile, { seed: true, now: () => fixedNow });
    expect(notSeeded.listPolls()).toEqual([]);
  });

  it("refuses corrupt or unfamiliar data files without overwriting them", () => {
    const corrupt = path.join(tmpDir, "corrupt.json");
    writeFileSync(corrupt, "{ this is not json", "utf8");
    expect(() => new PollStore(corrupt)).toThrow(/not valid JSON/);
    expect(readFileSync(corrupt, "utf8")).toBe("{ this is not json");

    const wrongVersion = path.join(tmpDir, "wrong-version.json");
    writeFileSync(wrongVersion, JSON.stringify({ version: 2, polls: [], ballots: [] }), "utf8");
    expect(() => new PollStore(wrongVersion)).toThrow(/unexpected shape/);

    const badPoll = path.join(tmpDir, "bad-poll.json");
    writeFileSync(badPoll, JSON.stringify({ version: 1, polls: [{ id: 1 }], ballots: [] }), "utf8");
    expect(() => new PollStore(badPoll)).toThrow(/unexpected shape/);

    const badBallot = path.join(tmpDir, "bad-ballot.json");
    writeFileSync(
      badBallot,
      JSON.stringify({
        version: 1,
        polls: [
          {
            id: "x",
            title: "t",
            description: "",
            status: "open",
            createdAt: "2026-01-01T00:00:00.000Z",
            adminHash: "abc",
            options: [{ id: "o1", label: "A" }],
          },
        ],
        ballots: [{ id: "b1", pollId: "x", voterHash: "h", rankings: "o1", createdAt: "2026-01-01T00:00:00.000Z" }],
      }),
      "utf8",
    );
    expect(() => new PollStore(badBallot)).toThrow(/unexpected shape/);
  });
});
