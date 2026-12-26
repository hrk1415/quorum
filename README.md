# Quorum

Ranked-choice polls with instant-runoff counting, live round-by-round results, and two **Primus zkTLS** features: GitHub-verified ballots and host-sealed result tallies. Create a poll, share the link, let voters rank options, then close and seal the result so anyone can verify the counts later.

Local demo attestor works out of the box (no keys). Real Primus Network mode activates when `PRIMUS_APP_ID` + `PRIMUS_APP_SECRET` are configured.

## Run it

```bash
npm install
npm run dev        # web http://localhost:5183 (Vite) + API http://localhost:8788 (Express, proxied)
```

```bash
npm test           # 114 tests in 6 files (ranking, IRV, formatting, API, Primus core + Primus API)
npm run build      # tsc --noEmit && vite build -> dist/
npm start          # tsx server/index.ts: serves API + dist on :5183 (PORT / QUORUM_DATA)
```

Environment: `PORT` (default 5183 for `npm start`), `QUORUM_DATA` (default `data/quorum.json`), `QUORUM_API_PORT` (dev API, default 8788), `QUORUM_WEB_PORT` (dev web, default 5183). On first start with an empty data file the store seeds two demo polls — `demo` (open, 17 ballots) and `books` (closed, 9 ballots).

## API

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | Liveness check. |
| `GET /api/primus/status` | Attestor scope/mode, strict flag, PADO addresses, fallback reason. |
| `GET /api/polls` | List polls (summaries). |
| `POST /api/polls` | Create a poll (`title`, `description`, `options`); returns the host admin token. |
| `GET /api/polls/:id` | Poll state, options, results (IRV rounds) and result attestation if sealed. |
| `GET /api/polls/:id/receipt` | Public receipt (poll id, status, counts, outcome, winner) used as the attested tally source. |
| `GET /api/polls/:id/ballot` | Ballot info for the browser token (`x-voter-token`). |
| `POST /api/polls/:id/verify-identity` | Attest a GitHub profile for the voter token → verified identity payload. |
| `POST /api/polls/:id/ballots` | Cast a ranked ballot (optionally with a verified identity). |
| `PATCH /api/polls/:id` | Host closes or reopens the poll (`x-admin-token`). |
| `POST /api/polls/:id/result-attestation` | Host seals a closed poll's receipt with Primus zkTLS. |

## Primus zkTLS in Quorum

### 1. GitHub-verified voter

`POST /api/polls/:id/verify-identity` with body `{ "provider": "github", "handle": "<login>" }` and header `x-voter-token`.

- **Attested request**: `GET https://api.github.com/users/<login>` (override with `githubApiBase` for tests) with `accept: application/vnd.github+json` and `user-agent: Quorum-Primus-Demo`.
- **Resolved fields**: `login` ← `$.login`, `id` ← `$.id`. Condition: `login != ""`.
- **Recipient binding**: the attestation recipient is derived from `quorum:voter-recipient:v1:<pollId>:<voterToken>` so a proof only works for that poll + ballot.
- **Checks**: the attested login must match the requested handle; one GitHub account (`identityHashFor("github", id)`) can verify at most one ballot per poll — a second attempt returns `409 identity_in_use`. Invalid handles → `400 invalid_handle`; closed poll → `403 poll_closed`; wrong provider → `400 unsupported_provider`.
- **Response**: `{ identity: { provider, login, id }, attestation, verification, mode, modeLabel, attestorAddress, fallbackReason }`.
- **UI**: a verified badge on the ballot after a successful attestation; the verified ballot counter increments in poll results.

### 2. Host-sealed result tally

`POST /api/polls/:id/result-attestation` with header `x-admin-token` (poll must be closed).

- The attestor fetches this server's own public receipt URL (`GET /api/polls/:id/receipt`) and signs the receipt fields (poll id, status, counts, outcome, winner — `RECEIPT_RESOLVES` in `server/app.ts`).
- **Conditions**: `pollId != ""` and `status = "closed"`.
- **Recipient**: derived from `quorum:result-recipient:v1:<pollId>`.
- Sealing again after reopening/reclosing replaces the stored attestation with a fresh signature. The poll response exposes `resultAttestation` with `summary`, `attestation`, `verification`, `mode`, `modeLabel`, `attestorAddress`, `fallbackReason`, `attestedAt`.
- Invalid state or failed verification → `409 poll_open`, `401 admin_required`, `403 forbidden`, `502 verification_failed`.

### Attestor modes

| Mode | When | Signer |
| --- | --- | --- |
| `local` | Default — no Primus credentials | Deterministic demo key derived from `keccak256("primus-local-demo-attestor:v1:quorum")`; performs the real HTTPS/loopback fetch, JSONPath extraction and verification. |
| `primus-network` | `PRIMUS_APP_ID` + `PRIMUS_APP_SECRET` set | Real `@primuslabs/zktls-core-sdk`; signed by the PADO attestor address. |

Environment variables read by `createPrimusServiceFromEnv("quorum")`:

| Variable | Meaning |
| --- | --- |
| `PRIMUS_APP_ID`, `PRIMUS_APP_SECRET` | Primus Network credentials; both required for network mode. |
| `PRIMUS_STRICT=1` | Disable fallback to the local attestor (network errors become HTTP 502). |
| `PRIMUS_ALGO_MODE` | `wasm` (default), `native` or `auto` for the SDK prover. |
| `PRIMUS_TIMEOUT_MS` | Attestation timeout in milliseconds (SDK default otherwise). |
| `PRIMUS_LOCAL_PRIVATE_KEY` | Optional EVM key for the local demo attestor (hex, with or without `0x`). |

## Project layout

```
server/
  index.ts       production entry: Express API + dist/ on PORT, data file from QUORUM_DATA
  app.ts         Express app: poll routes, identity attestation, result seal, static serving
  primus.ts      Primus-format core: local + network attestors, ECDSA signing, verification
  store.ts       JSON-backed PollStore (polls, ballots, verified identities, seals)
  seed.ts        demo polls ("demo", "books")
scripts/
  dev.mjs        runs tsx API (:8788) + Vite (:5183) together
src/
  lib/           types (incl. PrimusAttestation, PrimusVerification, VerifiedIdentity, PollReceipt)
  pages/, components/   UI for poll list, creation, ballot, results
tests/
  ranking, irv, format, api, primus, primus-api   (114 tests)
```

Data: JSON file (default `data/quorum.json`), no external database. Identity source: GitHub public users API.
