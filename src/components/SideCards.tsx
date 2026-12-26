import type { CSSProperties } from "react";
import {
  BadgeCheck,
  Check,
  CircleAlert,
  ClipboardCheck,
  Gavel,
  Info,
  LoaderCircle,
  Lock,
  LockOpen,
  ShieldCheck,
} from "lucide-react";
import { formatDate, optionColor, pluralize } from "../lib/format";
import type { BallotView, Poll, ResultAttestationView } from "../lib/types";

/** Shown after a ballot is cast (or recovered from a previous visit). */
export function VotedCard({
  poll,
  ballot,
  justVoted,
  conflict,
  ballotCount,
}: {
  poll: Poll;
  ballot: BallotView;
  justVoted: boolean;
  conflict: boolean;
  ballotCount: number;
}) {
  const optionById = new Map(poll.options.map((option, index) => [option.id, { option, index }]));
  const ranked = ballot.rankings.flatMap((optionId) => {
    const found = optionById.get(optionId);
    return found ? [{ id: optionId, option: found.option, index: found.index }] : [];
  });
  const unrankedCount = Math.max(0, poll.options.length - ranked.length);

  return (
    <section className="card voted-card" aria-labelledby="voted-title">
      <div className="voted-head">
        <span className="stamp stamp-success" aria-hidden="true">
          <Check size={22} />
        </span>
        <div>
          <p className="eyebrow">Ballot received</p>
          <h2 className="card-title" id="voted-title">
            {justVoted ? "You’re counted." : "Your ballot is in."}
          </h2>
        </div>
      </div>

      {justVoted ? (
        <div className="alert alert-success" role="status">
          <ClipboardCheck size={17} aria-hidden="true" />
          <span>
            Ballot #{ballotCount} is counted. The rounds updated straight away — have a look.
          </span>
        </div>
      ) : null}

      {conflict && !justVoted ? (
        <div className="alert alert-info" role="status">
          <Info size={17} aria-hidden="true" />
          <span>This browser had already voted in this poll, so that earlier ballot stands.</span>
        </div>
      ) : null}

      {ballot.verified ? (
        <div className="primus-ballot-badge" role="status">
          <BadgeCheck size={16} aria-hidden="true" />
          <span>
            <strong>Verified with Primus zkTLS</strong> · GitHub @{ballot.verified.login}
          </span>
        </div>
      ) : null}

      <p className="voted-sub">
        Recorded on {formatDate(ballot.createdAt)}. Quorum keeps one ballot per browser, and a cast ballot
        can’t be edited — but the results beside it keep moving as other people vote.
      </p>

      <ol className="voted-list" aria-label="Your ranked choices">
        {ranked.map((item, position) => (
          <li
            key={item.id}
            className="voted-row"
            style={{ "--option-color": optionColor(item.index) } as CSSProperties}
          >
            <span className="rank-badge" aria-hidden="true">
              {position + 1}
            </span>
            <span className="option-dot" aria-hidden="true" />
            <span className="voted-label">{item.option.label}</span>
            {position === 0 ? <span className="rank-tag">First choice</span> : null}
          </li>
        ))}
      </ol>

      {unrankedCount > 0 ? (
        <p className="fine-print">
          You left {pluralize(unrankedCount, "option")} unranked. If every choice on your ballot runs out,
          your ballot becomes exhausted and drops out of the majority maths.
        </p>
      ) : null}
    </section>
  );
}

/** Shown to visitors who arrive after the host has closed voting. */
export function ClosedCard({ isHost }: { isHost: boolean }) {
  return (
    <section className="card closed-card" aria-labelledby="closed-title">
      <div className="voted-head">
        <span className="stamp stamp-locked" aria-hidden="true">
          <Lock size={20} />
        </span>
        <div>
          <p className="eyebrow">Voting closed</p>
          <h2 className="card-title" id="closed-title">
            This poll is locked.
          </h2>
        </div>
      </div>
      <p className="voted-sub">
        The host closed voting, so no new ballots can be cast. Every ballot already in is still counted,
        and the full round-by-round result stays open to read.
        {isHost ? " Changed your mind? Reopen it from the host controls." : null}
      </p>
    </section>
  );
}

/** Shown when this browser holds the host key for the poll. */
export function HostCard({
  poll,
  busy,
  error,
  sealing = false,
  sealError = null,
  resultAttestation = null,
  onToggle,
  onSeal,
}: {
  poll: Poll;
  busy: boolean;
  error: string | null;
  sealing?: boolean;
  sealError?: string | null;
  resultAttestation?: ResultAttestationView | null;
  onToggle: () => void;
  onSeal?: () => void;
}) {
  const isOpen = poll.status === "open";
  return (
    <section className="card host-card" aria-labelledby="host-title">
      <div className="host-head">
        <span className="stamp stamp-key" aria-hidden="true">
          <Gavel size={20} />
        </span>
        <div>
          <p className="eyebrow">Host controls</p>
          <h2 className="card-title" id="host-title">
            You hold this poll’s host key.
          </h2>
        </div>
      </div>
      <p className="voted-sub">
        {isOpen
          ? "Closing stops new ballots without touching the ones already counted. You can reopen voting at any time."
          : "Voting is closed. Reopening lets people cast new ballots again; every ballot already in stays counted. You can also seal the closed tally with Primus zkTLS so anyone can verify it later."}
      </p>
      {error ? (
        <div className="alert alert-error" role="alert">
          <CircleAlert size={17} aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}
      <div className="host-actions">
        <button
          type="button"
          className={isOpen ? "btn btn-dark" : "btn btn-primary"}
          onClick={onToggle}
          disabled={busy}
        >
          {busy ? (
            <>
              <LoaderCircle size={17} className="spin" aria-hidden="true" /> Saving…
            </>
          ) : isOpen ? (
            <>
              <Lock size={16} aria-hidden="true" /> Close voting
            </>
          ) : (
            <>
              <LockOpen size={16} aria-hidden="true" /> Reopen voting
            </>
          )}
        </button>
        <span className="host-state-note">
          Currently {isOpen ? "open — accepting ballots" : "closed — read-only"}.
        </span>
      </div>

      {!isOpen && onSeal ? (
        <div className="host-seal">
          <div className="host-seal-copy">
            <span className="host-seal-icon" aria-hidden="true">
              <ShieldCheck size={17} />
            </span>
            <div>
              <p className="host-seal-title">
                {resultAttestation ? "Tally sealed with Primus zkTLS" : "Seal the tally with Primus zkTLS"}
              </p>
              <p className="host-seal-text">
                {resultAttestation
                  ? `Signed ${new Date(resultAttestation.attestedAt).toLocaleString()} by the ${
                      resultAttestation.mode === "primus-network"
                        ? "Primus Network"
                        : "local demo attestor"
                    } · ${pluralize(resultAttestation.summary.ballotCount, "ballot")}, ${
                      resultAttestation.summary.verifiedBallotCount
                    } verified.`
                  : "The attestor fetches this poll’s public receipt and signs the final counts, outcome and winner. Resealing replaces the earlier proof."}
              </p>
            </div>
          </div>
          {sealError ? (
            <div className="alert alert-error" role="alert">
              <CircleAlert size={17} aria-hidden="true" />
              <span>{sealError}</span>
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn-small btn-seal"
            onClick={onSeal}
            disabled={sealing || busy}
          >
            {sealing ? (
              <>
                <LoaderCircle size={15} className="spin" aria-hidden="true" /> Sealing…
              </>
            ) : (
              <>
                <ShieldCheck size={15} aria-hidden="true" />{" "}
                {resultAttestation ? "Reseal result" : "Seal result with Primus zkTLS"}
              </>
            )}
          </button>
        </div>
      ) : null}

      <p className="fine-print">
        The host key lives only in this browser’s local storage. Clearing site data or switching browsers
        gives up host controls.
      </p>
    </section>
  );
}
