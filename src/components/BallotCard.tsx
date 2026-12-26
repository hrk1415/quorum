import { useMemo, useState, type CSSProperties, type FormEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  Check,
  CircleAlert,
  ListOrdered,
  LoaderCircle,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import { optionColor } from "../lib/format";
import { moveRank, rankOption, rankRemaining, remainingOptions, unrankOption } from "../lib/ranking";
import type { IdentityAttestationResponse, Poll } from "../lib/types";

interface BallotCardProps {
  poll: Poll;
  busy: boolean;
  error: string | null;
  /** Primus zkTLS identity attestation waiting to ride along with this ballot. */
  identity: IdentityAttestationResponse | null;
  verifying: boolean;
  verifyError: string | null;
  onCast: (rankings: string[]) => void;
  onVerify: (handle: string) => void;
  onClearIdentity: () => void;
}

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/**
 * Ranked ballot editor. Options start in an "unranked" pool; adding one puts
 * it at the end of the ranking, and the arrow buttons reorder it in place.
 * Voters can optionally attach a Primus zkTLS-attested GitHub identity.
 */
export function BallotCard({
  poll,
  busy,
  error,
  identity,
  verifying,
  verifyError,
  onCast,
  onVerify,
  onClearIdentity,
}: BallotCardProps) {
  const [rankings, setRankings] = useState<string[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [handle, setHandle] = useState("");
  const [handleHint, setHandleHint] = useState<string | null>(null);

  const optionById = useMemo(
    () => new Map(poll.options.map((option, index) => [option.id, { option, index }])),
    [poll.options],
  );
  const allIds = useMemo(() => poll.options.map((option) => option.id), [poll.options]);
  const unrankedIds = remainingOptions(rankings, allIds);

  function addToRanking(optionId: string) {
    setRankings((previous) => rankOption(previous, optionId));
    setHint(null);
  }

  function removeFromRanking(optionId: string) {
    setRankings((previous) => unrankOption(previous, optionId));
  }

  function shift(optionId: string, direction: -1 | 1) {
    setRankings((previous) => moveRank(previous, optionId, direction));
  }

  function rankAllRemaining() {
    setRankings((previous) => rankRemaining(previous, allIds));
    setHint(null);
  }

  function clearRanking() {
    setRankings([]);
    setHint(null);
  }

  function submitVerify() {
    if (verifying || busy) return;
    const trimmed = handle.trim().replace(/^@/, "");
    if (!trimmed) {
      setHandleHint("Enter your GitHub username first (for example octocat).");
      return;
    }
    setHandleHint(null);
    onVerify(trimmed);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (rankings.length === 0) {
      setHint("Rank at least one option before casting your ballot.");
      return;
    }
    setHint(null);
    onCast(rankings);
  }

  return (
    <section className="card ballot-card" aria-labelledby="ballot-title">
      <form onSubmit={handleSubmit} noValidate>
        <div className="card-head">
          <p className="eyebrow">Your ballot</p>
          <h2 className="card-title" id="ballot-title">
            Rank the options you can live with.
          </h2>
          <p className="card-sub">
            Put your favourite first. If it gets eliminated, your vote moves to the next option on your
            list. Ranking one option is enough to vote; ranking more gives your ballot more chances.
          </p>
        </div>

        {hint || error ? (
          <div className="alert alert-error" role="alert">
            <CircleAlert size={17} aria-hidden="true" />
            <span>{hint ?? error}</span>
          </div>
        ) : null}

        <div className="ballot-panel">
          <div className="panel-head">
            <h3 className="panel-title">
              <span className="panel-step" aria-hidden="true">
                1
              </span>
              Ranked, in order
            </h3>
            {rankings.length > 0 ? (
              <button type="button" className="text-btn" onClick={clearRanking} disabled={busy}>
                <RotateCcw size={13} aria-hidden="true" /> Clear
              </button>
            ) : null}
          </div>

          {rankings.length === 0 ? (
            <p className="panel-empty">
              Nothing ranked yet. Add options from the list below — the first one you add becomes your top
              choice.
            </p>
          ) : (
            <ol className="rank-list">
              {rankings.map((optionId, position) => {
                const info = optionById.get(optionId);
                if (!info) return null;
                const label = info.option.label;
                return (
                  <li
                    key={optionId}
                    className="rank-row"
                    style={{ "--option-color": optionColor(info.index) } as CSSProperties}
                  >
                    <span className="rank-badge" aria-label={`Rank ${position + 1}`}>
                      {position + 1}
                    </span>
                    <span className="option-dot" aria-hidden="true" />
                    <span className="rank-label">{label}</span>
                    <span className="rank-controls">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => shift(optionId, -1)}
                        disabled={position === 0 || busy}
                        aria-label={`Move ${label} up`}
                        title="Move up"
                      >
                        <ArrowUp size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => shift(optionId, 1)}
                        disabled={position === rankings.length - 1 || busy}
                        aria-label={`Move ${label} down`}
                        title="Move down"
                      >
                        <ArrowDown size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn-remove"
                        onClick={() => removeFromRanking(optionId)}
                        disabled={busy}
                        aria-label={`Remove ${label} from your ranking`}
                        title="Remove from ranking"
                      >
                        <X size={15} aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        <div className="ballot-panel">
          <div className="panel-head">
            <h3 className="panel-title">
              <span className="panel-step" aria-hidden="true">
                2
              </span>
              Not ranked yet
            </h3>
            {unrankedIds.length > 0 ? (
              <button type="button" className="text-btn" onClick={rankAllRemaining} disabled={busy}>
                <ListOrdered size={13} aria-hidden="true" /> Rank all in listed order
              </button>
            ) : null}
          </div>

          {unrankedIds.length === 0 ? (
            <p className="panel-empty panel-empty-done">
              <Check size={15} aria-hidden="true" /> Every option is on your ballot.
            </p>
          ) : (
            <ul className="pick-list">
              {unrankedIds.map((optionId) => {
                const info = optionById.get(optionId);
                if (!info) return null;
                const label = info.option.label;
                return (
                  <li
                    key={optionId}
                    className="pick-row"
                    style={{ "--option-color": optionColor(info.index) } as CSSProperties}
                  >
                    <span className="option-dot" aria-hidden="true" />
                    <span className="pick-label">{label}</span>
                    <button
                      type="button"
                      className="btn btn-small btn-rank"
                      onClick={() => addToRanking(optionId)}
                      disabled={busy}
                      aria-label={`Add ${label} to your ranking`}
                    >
                      <Plus size={14} aria-hidden="true" /> Rank
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="ballot-panel verify-panel">
          <div className="panel-head">
            <h3 className="panel-title">
              <span className="panel-step" aria-hidden="true">
                3
              </span>
              Verify with GitHub
              <span className="optional-tag">optional</span>
            </h3>
            {identity ? (
              <button
                type="button"
                className="text-btn"
                onClick={onClearIdentity}
                disabled={busy || verifying}
              >
                <RotateCcw size={13} aria-hidden="true" /> Remove
              </button>
            ) : null}
          </div>

          {identity ? (
            <div className="primus-identity">
              <span className="primus-seal-badge">
                <BadgeCheck size={15} aria-hidden="true" /> GitHub @{identity.identity.login} verified
              </span>
              <p className="primus-identity-note">
                Your ballot will carry a Primus zkTLS proof of{" "}
                <strong>github.com/{identity.identity.login}</strong> (account #{identity.identity.id}),
                signed by the{" "}
                {identity.mode === "primus-network" ? "Primus Network" : "local demo attestor"}{" "}
                <code title={identity.attestorAddress}>{shortAddress(identity.attestorAddress)}</code>
                . One verified ballot per GitHub account per poll.
              </p>
            </div>
          ) : (
            <>
              <p className="panel-empty">
                Optional: prove you control a GitHub account. Quorum attests your public profile with
                Primus zkTLS and attaches the signed proof to your ballot — no password or OAuth needed.
              </p>
              <div className="verify-row">
                <div className="verify-field">
                  <span className="verify-at" aria-hidden="true">
                    @
                  </span>
                  <input
                    id="github-handle"
                    className="input verify-input"
                    type="text"
                    placeholder="github username"
                    aria-label="GitHub username"
                    value={handle}
                    onChange={(event) => {
                      setHandle(event.target.value);
                      setHandleHint(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        submitVerify();
                      }
                    }}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={busy || verifying}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-small btn-verify"
                  onClick={submitVerify}
                  disabled={busy || verifying}
                >
                  {verifying ? (
                    <>
                      <LoaderCircle size={15} className="spin" aria-hidden="true" /> Attesting…
                    </>
                  ) : (
                    <>
                      <ShieldCheck size={15} aria-hidden="true" /> Verify with GitHub
                    </>
                  )}
                </button>
              </div>
              {handleHint || verifyError ? (
                <p className="field-error primus-error" role="alert">
                  <CircleAlert size={14} aria-hidden="true" />
                  <span>{handleHint ?? verifyError}</span>
                </p>
              ) : null}
            </>
          )}
        </div>

        <div className="ballot-actions">
          <button type="submit" className="btn btn-primary btn-cast" disabled={busy}>
            {busy ? (
              <>
                <LoaderCircle size={17} className="spin" aria-hidden="true" /> Casting ballot…
              </>
            ) : (
              <>
                <Send size={16} aria-hidden="true" /> Cast my ballot
              </>
            )}
          </button>
          <span className="ballot-hint" aria-live="polite">
            {rankings.length === 0
              ? "Rank at least one option to vote."
              : `${rankings.length} of ${poll.options.length} options ranked${
                  identity ? ` · GitHub @${identity.identity.login} verified` : ""
                }`}
          </span>
        </div>
      </form>
    </section>
  );
}
