/**
 * Browser-side API client plus the small bits of local state Quorum keeps:
 * a voter token (one per browser, hashed per poll on the server) and the host
 * key for polls created from this browser.
 */
import type {
  ApiErrorBody,
  BallotResponse,
  CastBallotInput,
  CastBallotResponse,
  CreatePollInput,
  CreatePollResponse,
  IdentityAttestationResponse,
  PollListResponse,
  PollResponse,
  PollStatus,
  PrimusAttestation,
  SealResultResponse,
} from "./types";

const VOTER_KEY = "quorum.voter.v1";
const ADMIN_PREFIX = "quorum.admin.";
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{8,128}$/;

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly field?: string;

  constructor(message: string, code: string, status: number, field?: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.field = field;
  }
}

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked or full; tokens still work for this page view.
  }
}

function createVoterToken(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    // Fall through to Math.random.
  }
  let token = "";
  while (token.length < 32) token += Math.floor(Math.random() * 36).toString(36);
  return token.slice(0, 32);
}

let cachedVoterToken: string | null = null;

/** Stable browser token used to recognise a voter's own ballot and block duplicates. */
export function getVoterToken(): string {
  if (cachedVoterToken) return cachedVoterToken;
  const stored = readStorage(VOTER_KEY);
  if (stored && TOKEN_PATTERN.test(stored)) {
    cachedVoterToken = stored;
    return stored;
  }
  const token = createVoterToken();
  cachedVoterToken = token;
  writeStorage(VOTER_KEY, token);
  return token;
}

/** Host key for a poll created in this browser, if one was saved. */
export function getAdminToken(pollId: string): string | null {
  const token = readStorage(ADMIN_PREFIX + pollId);
  return token && TOKEN_PATTERN.test(token) ? token : null;
}

export function setAdminToken(pollId: string, token: string): void {
  writeStorage(ADMIN_PREFIX + pollId, token);
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? "GET",
      headers: {
        Accept: "application/json",
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(options.headers ?? {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(
      "Could not reach the Quorum server. Check your connection and try again.",
      "network_error",
      0,
    );
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const detail = (payload as Partial<ApiErrorBody> | null)?.error;
    throw new ApiError(
      detail?.message ?? "Something went wrong. Please try again.",
      detail?.code ?? "request_failed",
      response.status,
      detail?.field,
    );
  }

  return payload as T;
}

export function fetchPolls(): Promise<PollListResponse> {
  return request<PollListResponse>("/api/polls");
}

export function createPoll(input: CreatePollInput): Promise<CreatePollResponse> {
  return request<CreatePollResponse>("/api/polls", { method: "POST", body: input });
}

export function fetchPoll(id: string): Promise<PollResponse> {
  return request<PollResponse>(`/api/polls/${encodeURIComponent(id)}`);
}

export function fetchMyBallot(id: string): Promise<BallotResponse> {
  return request<BallotResponse>(`/api/polls/${encodeURIComponent(id)}/ballot`, {
    headers: { "x-voter-token": getVoterToken() },
  });
}

export function castBallot(
  id: string,
  rankings: string[],
  attestation?: PrimusAttestation,
): Promise<CastBallotResponse> {
  const body: CastBallotInput = attestation ? { rankings, attestation } : { rankings };
  return request<CastBallotResponse>(`/api/polls/${encodeURIComponent(id)}/ballots`, {
    method: "POST",
    body,
    headers: { "x-voter-token": getVoterToken() },
  });
}

/** Attest a GitHub profile with Primus zkTLS for this browser's ballot on the poll. */
export function verifyIdentity(id: string, handle: string): Promise<IdentityAttestationResponse> {
  return request<IdentityAttestationResponse>(`/api/polls/${encodeURIComponent(id)}/verify-identity`, {
    method: "POST",
    body: { provider: "github", handle },
    headers: { "x-voter-token": getVoterToken() },
  });
}

export function updatePollStatus(id: string, status: PollStatus): Promise<PollResponse> {
  const adminToken = getAdminToken(id);
  if (!adminToken) {
    return Promise.reject(
      new ApiError("This browser doesn't hold the host key for that poll.", "admin_required", 401),
    );
  }
  return request<PollResponse>(`/api/polls/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { status },
    headers: { "x-admin-token": adminToken },
  });
}

/** Host-only: seal the closed poll's tally with a Primus zkTLS attestation. */
export function sealResult(id: string): Promise<SealResultResponse> {
  const adminToken = getAdminToken(id);
  if (!adminToken) {
    return Promise.reject(
      new ApiError("This browser doesn't hold the host key for that poll.", "admin_required", 401),
    );
  }
  return request<SealResultResponse>(`/api/polls/${encodeURIComponent(id)}/result-attestation`, {
    method: "POST",
    headers: { "x-admin-token": adminToken },
  });
}
