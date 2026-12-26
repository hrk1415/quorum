import type { CSSProperties } from "react";
import {
  CircleAlert,
  CircleCheck,
  Gavel,
  Handshake,
  Info,
  Minus,
  RefreshCw,
  ShieldCheck,
  Trophy,
  Vote,
} from "lucide-react";
import { formatShare, optionColor, pluralize } from "../lib/format";
import type { IrvResult, Poll, ResultAttestationView, Round } from "../lib/types";

interface ResultsCardProps {
  poll: Poll;
  results: IrvResult;
  ballotCount: number;
  verifiedBallotCount: number;
  resultAttestation: ResultAttestationView | null;
  refreshing: boolean;
  notice: string | null;
  onRefresh: () => void;
}

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

function prettySignedData(data: string): string {
  try {
    return JSON.stringify(JSON.parse(data), null, 2);
  } catch {
    return data;
  }
}

function SealPanel({ seal }: { seal: ResultAttestationView }) {
  const valid = seal.verification.valid === true;
  const { summary } = seal;
  return (
    <aside className="primus-seal-panel" aria-label="Primus zkTLS result seal">
      <div className="primus-seal-top">
        <span className="primus-seal-icon" aria-hidden="true">
          <ShieldCheck size={19} />
        </span>
        <div className="primus-seal-copy">
          <p className="eyebrow">Primus zkTLS result seal</p>
          <h3 className="primus-seal-title">
            {valid ? "This tally is signed and verified." : "Seal verification failed."}
          </h3>
          <p className="primus-seal-text">
            {summary.ballotCount} {summary.ballotCount === 1 ? "ballot" : "ballots"} sealed,{" "}
            {summary.verifiedBallotCount} with a verified GitHub identity. Outcome:{" "}
            <strong>
              {summary.outcome}
              {summary.winnerLabel ? ` — ${summary.winnerLabel}` : ""}
            </strong>
            .
          </p>
        </div>
        <span className="primus-mode-tag">
          {seal.mode === "primus-network" ? "Primus Network" : "Local demo attestor"}
        </span>
      </div>
      <dl className="primus-seal-grid">
        <div>
          <dt>Attestor</dt>
          <dd title={seal.attestorAddress}>{shortAddress(seal.attestorAddress)}</dd>
        </div>
        <div>
          <dt>Sealed at</dt>
          <dd>{new Date(seal.attestedAt).toLocaleString()}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd title={seal.attestation.request.url}>/api/polls/{summary.pollId}/receipt</dd>
        </div>
        <div>
          <dt>Seal status</dt>
          <dd>{valid ? "Verified" : "Invalid"}</dd>
        </div>
      </dl>
      <details className="primus-seal-details">
        <summary>Inspect the signed tally</summary>
        <pre>{prettySignedData(seal.attestation.data)}</pre>
      </details>
    </aside>
  );
}

interface OptionInfo {
  label: string;
  index: number;
}

type OptionIndex = ReadonlyMap<string, OptionInfo>;

function joinNames(names: string[]): string {
  if (names.length === 0) return "No options";
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function OutcomeBanner({
  poll,
  results,
  ballotCount,
  optionById,
}: {
  poll: Poll;
  results: IrvResult;
  ballotCount: number;
  optionById: OptionIndex;
}) {
  if (results.outcome === "no-ballots") {
    return (
      <div className="outcome outcome-empty">
        <span className="stamp stamp-quiet" aria-hidden="true">
          <Vote size={20} />
        </span>
        <div>
          <p className="eyebrow">No ballots yet</p>
          <h3 className="outcome-title">
            {poll.status === "open"
              ? "The count starts with the first ballot."
              : "Nobody cast a ballot before voting closed."}
          </h3>
          <p className="outcome-text">
            {poll.status === "open"
              ? "Cast yours and the first round appears here straight away."
              : "There is nothing to count, so this poll has no winner."}
          </p>
        </div>
      </div>
    );
  }

  if (results.outcome === "winner" && results.winnerId) {
    const winner = optionById.get(results.winnerId);
    const finalRound = results.rounds[results.rounds.length - 1];
    const topCount = finalRound.counts[0];
    return (
      <div className="outcome outcome-winner">
        <span className="stamp stamp-gold" aria-hidden="true">
          <Trophy size={22} />
        </span>
        <div className="outcome-copy">
          <p className="eyebrow">Winner · after {pluralize(results.rounds.length, "round")}</p>
          <h3 className="outcome-title">{winner?.label ?? results.winnerId}</h3>
          <p className="outcome-text">
            Strict majority with <strong>{topCount.votes}</strong> of{" "}
            <strong>{pluralize(finalRound.activeBallots, "continuing ballot")}</strong> (
            {formatShare(topCount.share)}). {pluralize(ballotCount, "ballot")} cast in total.
          </p>
        </div>
        {winner ? (
          <span
            className="outcome-swatch"
            style={{ background: optionColor(winner.index) }}
            aria-hidden="true"
          />
        ) : null}
      </div>
    );
  }

  if (results.outcome === "tie") {
    const names = results.tiedIds.map((optionId) => optionById.get(optionId)?.label ?? optionId);
    const finalRound = results.rounds[results.rounds.length - 1];
    const topVotes = finalRound?.counts[0]?.votes ?? 0;
    return (
      <div className="outcome outcome-tie">
        <span className="stamp stamp-teal" aria-hidden="true">
          <Handshake size={22} />
        </span>
        <div className="outcome-copy">
          <p className="eyebrow">Tie · {pluralize(results.tiedIds.length, "option")} level</p>
          <h3 className="outcome-title">{joinNames(names)}</h3>
          <p className="outcome-text">
            Still level on <strong>{topVotes}</strong> votes each after{" "}
            {pluralize(results.rounds.length, "round")}. When every remaining option is tied, Quorum stops
            and reports the tie rather than drawing lots for a winner.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="outcome outcome-exhausted">
      <span className="stamp stamp-quiet" aria-hidden="true">
        <Minus size={22} />
      </span>
      <div className="outcome-copy">
        <p className="eyebrow">No winner · exhausted ballots</p>
        <h3 className="outcome-title">Every ballot ran out of ranked options.</h3>
        <p className="outcome-text">
          In the final round, no continuing option was named on any ballot, so nobody can reach a majority.
          This happens when partial ballots only rank options that have already been eliminated.
        </p>
      </div>
    </div>
  );
}

function RoundBlock({
  round,
  isFinal,
  optionById,
}: {
  round: Round;
  isFinal: boolean;
  optionById: OptionIndex;
}) {
  const eliminated = round.eliminatedId ? optionById.get(round.eliminatedId) : undefined;
  const active = round.activeBallots;
  const majorityShare = active > 0 ? round.threshold / active : null;

  return (
    <article
      className={`round-card${round.eliminatedId ? " has-elimination" : ""}`}
      aria-label={`Round ${round.round}`}
    >
      <header className="round-head">
        <div className="round-title-wrap">
          <span className="round-number" aria-hidden="true">
            {String(round.round).padStart(2, "0")}
          </span>
          <h4 className="round-title">
            Round {round.round}
            {isFinal && !round.eliminatedId ? " · final" : ""}
          </h4>
        </div>
        {eliminated ? (
          <span className="chip chip-eliminated">
            <Minus size={13} aria-hidden="true" />
            <span>
              {eliminated.label} eliminated
              {round.elimination === "tie-break" ? " · tie-break" : ""}
            </span>
          </span>
        ) : (
          <span className="chip chip-gold">
            {isFinal ? <Trophy size={13} aria-hidden="true" /> : <CircleCheck size={13} aria-hidden="true" />}
            Majority reached
          </span>
        )}
      </header>

      <p className="round-meta">
        <span>{pluralize(active, "continuing ballot")}</span>
        <span className="dot-sep" aria-hidden="true">
          ·
        </span>
        <span>{round.threshold} needed for a majority</span>
        {round.exhaustedBallots > 0 ? (
          <>
            <span className="dot-sep" aria-hidden="true">
              ·
            </span>
            <span>{pluralize(round.exhaustedBallots, "ballot")} exhausted</span>
          </>
        ) : null}
      </p>

      <ul className="tally-list">
        {round.counts.map((count) => {
          const info = optionById.get(count.optionId);
          const label = info?.label ?? count.optionId;
          const sharePercent = Math.min(100, Math.max(0, count.share * 100));
          const width = count.votes > 0 ? Math.max(2, sharePercent) : 0;
          return (
            <li
              key={count.optionId}
              className={`tally-row${count.eliminated ? " is-eliminated" : ""}`}
              style={{ "--option-color": optionColor(info?.index ?? 0) } as CSSProperties}
            >
              <div className="tally-top">
                <span className="tally-name">
                  <span className="option-dot" aria-hidden="true" />
                  {label}
                  {count.eliminated ? <span className="elim-tag">eliminated</span> : null}
                </span>
                <span className="tally-num">
                  <strong>{count.votes}</strong> {formatShare(count.share)}
                </span>
              </div>
              <div
                className="tally-track"
                role="img"
                aria-label={`${label}: ${pluralize(count.votes, "vote")}, ${formatShare(count.share)} of continuing ballots`}
              >
                <span className="tally-fill" style={{ width: `${width}%` }} />
                {majorityShare !== null && majorityShare > 0 && majorityShare < 1 ? (
                  <span
                    className="tally-marker"
                    style={{ left: `${majorityShare * 100}%` }}
                    title={`Majority line: ${round.threshold} votes`}
                  />
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      {round.elimination === "tie-break" && eliminated ? (
        <p className="round-note">
          <Info size={14} aria-hidden="true" />
          <span>
            Tied for last on first choices, so the tie-break looked at every ranking across all ballots:{" "}
            {eliminated.label} was named on fewer and is eliminated. If that had also been level, the
            later-listed option would have gone.
          </span>
        </p>
      ) : null}
      {round.elimination === "fewest" && eliminated ? (
        <p className="round-note round-note-quiet">
          {eliminated.label} had the fewest votes. Ballots that ranked it first move to their next
          continuing choice for the next round.
        </p>
      ) : null}
    </article>
  );
}

export function ResultsCard({
  poll,
  results,
  ballotCount,
  verifiedBallotCount,
  resultAttestation,
  refreshing,
  notice,
  onRefresh,
}: ResultsCardProps) {
  const optionById = new Map<string, OptionInfo>();
  poll.options.forEach((option, index) => optionById.set(option.id, { label: option.label, index }));

  return (
    <section className="card results-card" aria-labelledby="results-title">
      <div className="results-head">
        <div>
          <p className="eyebrow">Live instant-runoff count</p>
          <h2 className="card-title" id="results-title">
            The count, round by round
          </h2>
        </div>
        <button
          type="button"
          className="btn btn-small btn-ghost"
          onClick={onRefresh}
          disabled={refreshing}
          title="Fetch the latest ballots and results"
        >
          <RefreshCw size={14} className={refreshing ? "spin" : undefined} aria-hidden="true" />
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {notice ? (
        <div className="alert alert-error" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <span>{notice}</span>
        </div>
      ) : null}

      <OutcomeBanner poll={poll} results={results} ballotCount={ballotCount} optionById={optionById} />

      <div className="verified-tally-line">
        <span>
          {verifiedBallotCount} of {pluralize(ballotCount, "ballot")} carried a Primus zkTLS-verified GitHub identity.
        </span>
      </div>

      {resultAttestation ? (
        <SealPanel seal={resultAttestation} />
      ) : poll.status === "closed" ? (
        <p className="primus-unsealed">
          <ShieldCheck size={14} aria-hidden="true" /> The host hasn’t sealed this closed tally with Primus
          zkTLS yet.
        </p>
      ) : null}

      {results.rounds.length > 0 ? (
        <div className="rounds">
          {results.rounds.map((round, index) => (
            <RoundBlock
              key={round.round}
              round={round}
              isFinal={index === results.rounds.length - 1}
              optionById={optionById}
            />
          ))}
        </div>
      ) : null}

      <footer className="rules">
        <h3 className="rules-title">
          <Gavel size={14} aria-hidden="true" /> How Quorum counts
        </h3>
        <ul>
          <li>
            Each round counts every ballot for its highest-ranked option that is still in the race. A
            strict majority — more than half of the continuing ballots — wins on the spot.
          </li>
          <li>
            No majority? The option with the fewest votes is eliminated and its ballots move to their next
            continuing choice. Ballots with nobody left to transfer to become <em>exhausted</em> and drop
            out of the majority maths.
          </li>
          <li>
            If several options tie for last, the one named on fewer ballots overall is eliminated; if
            they’re still level, the option listed later on the poll goes. If every remaining option is
            tied, the poll ends in a tie — no coin flips.
          </li>
        </ul>
      </footer>
    </section>
  );
}
