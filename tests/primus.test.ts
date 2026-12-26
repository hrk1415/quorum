import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { utils } from "ethers";
import {
  AttestorError,
  LocalAttestor,
  PRIMUS_PADO_ADDRESS,
  PRIMUS_TEST_PADO_ADDRESS,
  PrimusService,
  addressFromSeed,
  encodeAttestation,
  encodeRequest,
  encodeResponse,
  evaluateConditions,
  localAttestorKey,
  readJsonPath,
  recoverAttestor,
  verifyPrimusAttestation,
} from "../server/primus";
import type { PrimusAttestation } from "../src/lib/types";

const requireFromHere = createRequire(import.meta.url);
const primusSdkUtils = requireFromHere("@primuslabs/zktls-core-sdk/dist/utils.js") as {
  encodeAttestation(attestation: unknown): string;
  encodeRequest(request: unknown): string;
  encodeResponse(resolves: unknown): string;
};

const RECIPIENT = "0x00000000000000000000000000000000000000aa";
const FIXED_NOW = 1_700_000_000_000;
const GITHUB_URL = "https://api.github.com/users/octocat";
const RESOLVES = [
  { keyName: "login", parseType: "json", parsePath: "$.login" },
  { keyName: "id", parseType: "json", parsePath: "$.id" },
];

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function stubFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function identityInput(overrides: Partial<Parameters<PrimusService["attest"]>[0]> = {}) {
  return {
    request: { url: GITHUB_URL, headers: { accept: "application/vnd.github+json" } },
    resolves: RESOLVES,
    conditions: [[{ field: "login", op: "!=", value: "" }]],
    recipient: RECIPIENT,
    additionParams: { app: "test", purpose: "unit" },
    ...overrides,
  };
}

async function signAttestation(
  attestation: PrimusAttestation,
  privateKey: string,
): Promise<PrimusAttestation> {
  const signingKey = new utils.SigningKey(privateKey);
  const digest = encodeAttestation(attestation);
  return { ...attestation, signatures: [utils.joinSignature(signingKey.signDigest(digest))] };
}

describe("Primus encoding compatibility", () => {
  it("matches the encoding shipped in @primuslabs/zktls-core-sdk", async () => {
    const { fetchImpl } = stubFetch(() => jsonResponse({ login: "octocat", id: 583231 }));
    const service = new PrimusService({ scope: "test-encoding", fetchImpl, now: () => FIXED_NOW });
    const outcome = await service.attest(identityInput());
    const attestation = outcome.attestation;

    expect(encodeRequest(attestation.request)).toBe(primusSdkUtils.encodeRequest(attestation.request));
    expect(encodeResponse(attestation.reponseResolve)).toBe(
      primusSdkUtils.encodeResponse(attestation.reponseResolve),
    );
    expect(encodeAttestation(attestation)).toBe(primusSdkUtils.encodeAttestation(attestation));
    expect(recoverAttestor(attestation)).toBe(service.localAddress);
  });

  it("keeps the exact Primus field names, including reponseResolve", async () => {
    const { fetchImpl, calls } = stubFetch(() => jsonResponse({ login: "octocat", id: 583231 }));
    const service = new PrimusService({ scope: "test-shape", fetchImpl, now: () => FIXED_NOW });
    const { attestation } = await service.attest(identityInput());

    expect(Object.keys(attestation)).toEqual(
      expect.arrayContaining([
        "recipient",
        "request",
        "reponseResolve",
        "data",
        "attConditions",
        "timestamp",
        "additionParams",
        "signatures",
      ]),
    );
    expect(attestation.recipient).toBe(utils.getAddress(RECIPIENT));
    expect(attestation.request.url).toBe(GITHUB_URL);
    expect(attestation.request.method).toBe("GET");
    expect(attestation.request.body).toBe("");
    expect(JSON.parse(attestation.request.header)).toEqual({ accept: "application/vnd.github+json" });
    expect(attestation.data).toBe(JSON.stringify({ login: "octocat", id: 583231 }));
    expect(attestation.attConditions).toBe(
      JSON.stringify([[{ field: "login", op: "!=", value: "" }]]),
    );
    expect(attestation.timestamp).toBe(FIXED_NOW);
    expect(attestation.additionParams).toBe(JSON.stringify({ app: "test", purpose: "unit" }));
    expect(attestation.signatures).toHaveLength(1);
    expect(attestation.signatures[0]).toMatch(/^0x[0-9a-f]{130}$/);
    expect(attestation.attestors?.[0].attestorAddr).toBe(service.localAddress);
    expect(calls[0].url).toBe(GITHUB_URL);
    expect(calls[0].init?.method).toBe("GET");
  });

  it("derives deterministic, distinct addresses from seeds and scopes", () => {
    const a = addressFromSeed("quorum:voter-recipient:v1:poll:token");
    const b = addressFromSeed("quorum:voter-recipient:v1:poll:token");
    const c = addressFromSeed("quorum:voter-recipient:v1:poll:other");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(utils.isAddress(a)).toBe(true);

    const refractKey = localAttestorKey("refract");
    const liltKey = localAttestorKey("lilt");
    expect(refractKey).toMatch(/^0x[0-9a-f]{64}$/);
    expect(refractKey).not.toBe(liltKey);
    expect(localAttestorKey("refract", `0x${"11".repeat(32)}`)).toBe(`0x${"11".repeat(32)}`);
  });
});

describe("JSONPath and condition helpers", () => {
  const doc = {
    login: "octocat",
    id: 583231,
    profile: { city: "Lisbon", tags: ["a", "b"], "weird key": 7 },
    items: [{ name: "first" }, { name: "second" }],
    nothing: null,
  };

  it("reads nested objects, arrays, quoted keys and null values", () => {
    expect(readJsonPath(doc, "$.login")).toBe("octocat");
    expect(readJsonPath(doc, "$.profile.city")).toBe("Lisbon");
    expect(readJsonPath(doc, "$.items[1].name")).toBe("second");
    expect(readJsonPath(doc, "$.profile.tags[0]")).toBe("a");
    expect(readJsonPath(doc, "$.profile['weird key']")).toBe(7);
    expect(readJsonPath(doc, '$["profile"]["city"]')).toBe("Lisbon");
    expect(readJsonPath(doc, "$.nothing")).toBeNull();
    expect(readJsonPath(doc, "$")).toBe(doc);
  });

  it("returns undefined for missing or malformed paths", () => {
    expect(readJsonPath(doc, "$.missing")).toBeUndefined();
    expect(readJsonPath(doc, "$.profile.missing")).toBeUndefined();
    expect(readJsonPath(doc, "$.items[5].name")).toBeUndefined();
    expect(readJsonPath(doc, "$.items.name")).toBeUndefined();
    expect(readJsonPath(doc, "$.profile.tags[no]")).toBeUndefined();
    expect(readJsonPath(doc, "login")).toBeUndefined();
    expect(readJsonPath(doc, "$.")).toBeUndefined();
    expect(readJsonPath(null, "$.login")).toBeUndefined();
  });

  it("evaluates equality, inequality and numeric comparisons", () => {
    const data = { login: "octocat", id: 583231, count: "12", empty: "" };
    expect(evaluateConditions(data, []).ok).toBe(true);
    expect(evaluateConditions(data, JSON.stringify([[{ field: "login", op: "=", value: "octocat" }]])).ok).toBe(true);
    expect(evaluateConditions(data, [[{ field: "id", op: "==", value: "583231" }]]).ok).toBe(true);
    expect(evaluateConditions(data, [[{ field: "id", op: ">", value: "1000" }]]).ok).toBe(true);
    expect(evaluateConditions(data, [[{ field: "count", op: ">=", value: "12" }]]).ok).toBe(true);
    expect(evaluateConditions(data, [[{ field: "count", op: "<", value: "12" }]]).ok).toBe(false);
    expect(evaluateConditions(data, [[{ field: "count", op: "<=", value: "12" }]]).ok).toBe(true);
    expect(evaluateConditions(data, [[{ field: "count", op: ">", value: "abc" }]]).ok).toBe(false);
    expect(evaluateConditions(data, [[{ field: "login", op: "!=", value: "" }]])).toEqual({ ok: true, problems: [] });
    expect(evaluateConditions(data, [[{ field: "login", op: "!=", value: "octocat" }]])).toMatchObject({ ok: false });
    expect(evaluateConditions(data, [[{ field: "empty", op: "=", value: "" }]])).toEqual({ ok: true, problems: [] });
    expect(evaluateConditions(data, [[{ field: "login", op: ">", value: "a" }]]).ok).toBe(false);
    expect(evaluateConditions(data, [[{ field: "missing", op: "!=", value: "x" }]]).ok).toBe(false);
    expect(evaluateConditions(data, [[{ field: "login", op: "~", value: "x" }]]).ok).toBe(false);
    expect(evaluateConditions(data, [[{ field: "login", op: "", value: "ignored" }]])).toEqual({ ok: true, problems: [] });
  });

  it("reports malformed attConditions strings", () => {
    expect(evaluateConditions({}, "{oops").ok).toBe(false);
    expect(evaluateConditions({}, '{"field":"a"}').ok).toBe(false);
    expect(evaluateConditions({}, "[]").ok).toBe(true);
    expect(evaluateConditions({}, "").ok).toBe(true);
    expect(evaluateConditions({ a: 1 }, [[{ field: "a", op: "=", value: "1" }]])).toEqual({ ok: true, problems: [] });
  });
});

describe("local Primus-format attestor", () => {
  it("fetches over HTTP, reveals the requested fields and signs verifiably", async () => {
    const { fetchImpl, calls } = stubFetch(() => jsonResponse({ login: "octocat", id: 583231, extra: "hidden" }));
    const service = new PrimusService({ scope: "quorum", fetchImpl, now: () => FIXED_NOW });
    const outcome = await service.attest(identityInput());

    expect(outcome.mode).toBe("local");
    expect(outcome.modeLabel).toMatch(/Local Primus-format attestor/);
    expect(outcome.attestorAddress).toBe(service.localAddress);
    expect(outcome.fallbackReason).toMatch(/PRIMUS_APP_ID/);
    expect(outcome.verification).toEqual({
      valid: true,
      signer: service.localAddress,
      signerKind: "local",
      checks: { structure: true, signature: true, trustedSigner: true, conditions: true },
      problems: [],
    });
    expect(JSON.parse(outcome.attestation.data)).toEqual({ login: "octocat", id: 583231 });
    expect(outcome.attestation.data).not.toContain("extra");
    expect(outcome.attestation.request.header).toContain("accept");
    expect(calls).toHaveLength(1);
  });

  it("rejects tampered data, conditions, signatures and recipients", async () => {
    const { fetchImpl } = stubFetch(() => jsonResponse({ login: "octocat", id: 583231 }));
    const service = new PrimusService({ scope: "quorum", fetchImpl, now: () => FIXED_NOW });
    const { attestation } = await service.attest(identityInput());

    const tamperedData = { ...attestation, data: JSON.stringify({ login: "mallory", id: 1 }) };
    const dataResult = service.verify(tamperedData);
    expect(dataResult.valid).toBe(false);
    expect(dataResult.checks.signature).toBe(true);
    expect(dataResult.checks.trustedSigner).toBe(false);

    const tamperedConditions = {
      ...attestation,
      attConditions: JSON.stringify([[{ field: "login", op: "=", value: "octocat" }]]),
    };
    expect(service.verify(tamperedConditions).valid).toBe(false);

    const tamperedRecipient = { ...attestation, recipient: "0x00000000000000000000000000000000000000bb" };
    expect(service.verify(tamperedRecipient).valid).toBe(false);

    const tamperedSignature = {
      ...attestation,
      signatures: [`0x${"11".repeat(65)}`],
    };
    expect(service.verify(tamperedSignature).valid).toBe(false);
    expect(service.verify(tamperedSignature).signerKind).toBe("unknown");
  });

  it("refuses attestations signed by an unknown key", async () => {
    const { fetchImpl } = stubFetch(() => jsonResponse({ login: "octocat", id: 583231 }));
    const service = new PrimusService({ scope: "quorum", fetchImpl, now: () => FIXED_NOW });
    const { attestation } = await service.attest(identityInput());
    const rogueKey = `0x${"22".repeat(32)}`;
    const rogue = await signAttestation({ ...attestation, signatures: [] }, rogueKey);

    const result = service.verify(rogue);
    expect(result.valid).toBe(false);
    expect(result.checks.signature).toBe(true);
    expect(result.checks.trustedSigner).toBe(false);
    expect(result.signerKind).toBe("unknown");
    expect(result.problems.join(" ")).toMatch(/not a trusted attestor/);

    // The same signature is accepted when that signer is trusted.
    const asNetwork = verifyPrimusAttestation(rogue, [{ address: result.signer!, kind: "primus-network" }]);
    expect(asNetwork.valid).toBe(true);
    expect(asNetwork.signerKind).toBe("primus-network");
  });

  it("reports malformed attestations without throwing", () => {
    const service = new PrimusService({ scope: "quorum", fetchImpl: stubFetch(() => jsonResponse({})).fetchImpl });
    for (const bad of [null, undefined, 42, "attestation", {}, { signatures: [] }]) {
      const result = service.verify(bad as unknown as PrimusAttestation);
      expect(result.valid).toBe(false);
      expect(result.checks.structure).toBe(false);
      expect(result.problems.length).toBeGreaterThan(0);
    }
  });

  it("trusts the PADO attestor addresses published by Primus", () => {
    expect(PRIMUS_PADO_ADDRESS).toBe(utils.getAddress("0x5Ed3176045F68617B0958a61ac1868875C98C14d"));
    expect(PRIMUS_TEST_PADO_ADDRESS).toBe(utils.getAddress("0xe02bd7a6c8aa401189aebb5bad755c2610940a73"));
    const service = new PrimusService({ scope: "quorum" });
    expect(service.status()).toMatchObject({
      scope: "quorum",
      networkConfigured: false,
      strict: false,
      padoAddress: PRIMUS_PADO_ADDRESS,
      padoTestAddress: PRIMUS_TEST_PADO_ADDRESS,
      localAttestorAddress: service.localAddress,
      fallbackReason: expect.stringMatching(/PRIMUS_APP_ID/),
    });
  });
});

describe("local attestor failure modes", () => {
  async function expectAttestorError(promise: Promise<unknown>, code: string): Promise<AttestorError> {
    try {
      await promise;
    } catch (error) {
      expect(error).toBeInstanceOf(AttestorError);
      expect((error as AttestorError).code).toBe(code);
      return error as AttestorError;
    }
    throw new Error(`Expected AttestorError(${code}) but the call resolved`);
  }

  it("maps upstream HTTP failures, timeouts and bad payloads to coded errors", async () => {
    const notFound = new LocalAttestor({
      scope: "quorum",
      fetchImpl: stubFetch(() => jsonResponse({ message: "Not Found" }, 404)).fetchImpl,
    });
    const missing = await expectAttestorError(notFound.attest(identityInput()), "upstream_not_found");
    expect(missing.upstreamStatus).toBe(404);

    const down = new LocalAttestor({
      scope: "quorum",
      fetchImpl: stubFetch(() => jsonResponse({ message: "boom" }, 500)).fetchImpl,
    });
    expect((await expectAttestorError(down.attest(identityInput()), "upstream_error")).upstreamStatus).toBe(500);

    const html = new LocalAttestor({
      scope: "quorum",
      fetchImpl: stubFetch(() => new Response("<html>nope</html>", { status: 200 })).fetchImpl,
    });
    await expectAttestorError(html.attest(identityInput()), "upstream_invalid_response");

    const noField = new LocalAttestor({
      scope: "quorum",
      fetchImpl: stubFetch(() => jsonResponse({ login: "octocat" })).fetchImpl,
    });
    await expectAttestorError(noField.attest(identityInput()), "resolve_failed");

    const unreachable = new LocalAttestor({
      scope: "quorum",
      fetchImpl: stubFetch(() => Promise.reject(new TypeError("fetch failed"))).fetchImpl,
    });
    await expectAttestorError(unreachable.attest(identityInput()), "upstream_unreachable");

    const slow = new LocalAttestor({
      scope: "quorum",
      timeoutMs: 20,
      fetchImpl: stubFetch(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          }),
      ).fetchImpl,
    });
    await expectAttestorError(slow.attest(identityInput()), "upstream_timeout");
  });

  it("rejects unsupported URLs, requests and unmet conditions", async () => {
    const { fetchImpl } = stubFetch(() => jsonResponse({ login: "", id: 1 }));
    const attestor = new LocalAttestor({ scope: "quorum", fetchImpl });

    await expectAttestorError(
      attestor.attest(identityInput({ request: { url: "http://example.com/users/octocat" } })),
      "invalid_request",
    );
    await expectAttestorError(
      attestor.attest(identityInput({ request: { url: "ftp://example.com/users/octocat" } })),
      "invalid_request",
    );
    await expectAttestorError(attestor.attest(identityInput({ request: { url: "not a url" } })), "invalid_request");
    await expectAttestorError(
      attestor.attest(identityInput({ request: { url: "https://user:pass@example.com/x" } })),
      "invalid_request",
    );
    await expectAttestorError(
      attestor.attest(identityInput({ request: { url: GITHUB_URL, method: "TRACE" } })),
      "invalid_request",
    );
    await expectAttestorError(attestor.attest(identityInput({ resolves: [] })), "invalid_request");
    await expectAttestorError(attestor.attest(identityInput({ recipient: "not-an-address" })), "invalid_request");
    await expectAttestorError(attestor.attest(identityInput({ timeoutMs: 5_000 })), "condition_failed");
  });

  it("allows loopback HTTP for local demo receipts but blocks other hosts", async () => {
    const { fetchImpl, calls } = stubFetch(() => jsonResponse({ ok: true }));
    const attestor = new LocalAttestor({ scope: "quorum", fetchImpl });
    const input = identityInput({
      request: { url: "http://127.0.0.1:5183/api/polls/demo/receipt" },
      resolves: [{ keyName: "ok", parseType: "json", parsePath: "$.ok" }],
      conditions: [],
    });
    const attestation = await attestor.attest(input);
    expect(attestation.request.url).toBe("http://127.0.0.1:5183/api/polls/demo/receipt");
    expect(calls[0].url).toBe("http://127.0.0.1:5183/api/polls/demo/receipt");

    const localhost = await attestor.attest(
      identityInput({
        request: { url: "http://localhost:8787/receipt" },
        resolves: [{ keyName: "ok", parseType: "json", parsePath: "$.ok" }],
        conditions: [],
      }),
    );
    expect(localhost.request.url).toBe("http://localhost:8787/receipt");

    const strict = new LocalAttestor({ scope: "quorum", fetchImpl, allowLoopbackHttp: false });
    await expectAttestorError(strict.attest(input), "invalid_request");
  });

  it("sends POST bodies and JSON content headers", async () => {
    const { fetchImpl, calls } = stubFetch(() => jsonResponse({ echoed: 42 }));
    const attestor = new LocalAttestor({ scope: "quorum", fetchImpl });
    const attestation = await attestor.attest(
      identityInput({
        request: {
          url: "https://example.com/api/echo",
          method: "post",
          headers: { "Content-Type": "application/json" },
          body: '{"hello":"world"}',
        },
        resolves: [{ keyName: "echoed", parseType: "json", parsePath: "$.echoed" }],
        conditions: [],
      }),
    );
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.body).toBe('{"hello":"world"}');
    expect(attestation.request.method).toBe("POST");
    expect(attestation.request.body).toBe('{"hello":"world"}');
    expect(JSON.parse(attestation.request.header)).toMatchObject({ "content-type": "application/json" });
  });
});

describe("Primus Network (SDK) integration and fallback", () => {
  it("tries the official SDK when credentials are configured, then falls back locally on invalid credentials", async () => {
    const { fetchImpl } = stubFetch(() => jsonResponse({ login: "octocat", id: 583231 }));
    const service = new PrimusService({
      scope: "quorum",
      appId: "0x0000000000000000000000000000000000000001",
      appSecret: `0x${"11".repeat(32)}`,
      algoMode: "wasm",
      timeoutMs: 15_000,
      fetchImpl,
    });
    expect(service.networkConfigured).toBe(true);

    const first = await service.attest(identityInput());
    expect(first.mode).toBe("local");
    expect(first.verification.valid).toBe(true);
    expect(first.fallbackReason).toMatch(/^Primus Network:/);
    expect(first.fallbackReason).toMatch(/Invalid app ID|0000|error|failed/i);
    expect(service.status().networkConfigured).toBe(true);
    expect(service.status().fallbackReason).toMatch(/^Primus Network:/);

    // A failed Primus Network attempt is remembered, so the next call stays fast.
    const started = Date.now();
    const second = await service.attest(identityInput());
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(second.mode).toBe("local");
    expect(second.fallbackReason).toBe(first.fallbackReason);
    await service.close();
  }, 30_000);

  it("skips the network for loopback URLs and in strict mode refuses to fall back", async () => {
    const { fetchImpl, calls } = stubFetch(() => jsonResponse({ ok: true }));
    const loopbackInput = identityInput({
      request: { url: "http://127.0.0.1:5199/receipt" },
      resolves: [{ keyName: "ok", parseType: "json", parsePath: "$.ok" }],
      conditions: [],
    });

    const configured = new PrimusService({
      scope: "quorum",
      appId: "demo-app",
      appSecret: `0x${"11".repeat(32)}`,
      fetchImpl,
    });
    const outcome = await configured.attest(loopbackInput);
    expect(outcome.mode).toBe("local");
    expect(outcome.fallbackReason).toMatch(/Loopback URLs/);
    expect(calls).toHaveLength(1);

    const strictNoCreds = new PrimusService({ scope: "quorum", strict: true, fetchImpl });
    await expect(strictNoCreds.attest(identityInput())).rejects.toMatchObject({
      name: "AttestorError",
      code: "primus_not_configured",
    });

    const strictConfigured = new PrimusService({
      scope: "quorum",
      strict: true,
      appId: "demo-app",
      appSecret: `0x${"11".repeat(32)}`,
      fetchImpl,
    });
    await expect(strictConfigured.attest(loopbackInput)).rejects.toMatchObject({
      name: "AttestorError",
      code: "primus_network_failed",
    });
    expect(calls).toHaveLength(1); // strict mode never touched the local fetch
  });
});
