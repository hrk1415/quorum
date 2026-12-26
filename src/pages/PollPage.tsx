import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ClipboardCheck,
  Clock,
  Copy,
  ListOrdered,
  LoaderCircle,
  Lock,
  RefreshCw,
  Vote,
} from "lucide-react";
import { AppLink, type Navigate } from "../components/AppLink";
import { BallotCard } from "../components/BallotCard";
import { ResultsCard } from "../components/ResultsCard";
import { ClosedCard, HostCard, VotedCard } from "../components/SideCards";
import {
  ApiError,
  castBallot,
  fetchMyBallot,
  fetchPoll,
  getAdminToken,
  sealResult,
  updatePollStatus,
  verifyIdentity,
} from "../lib/api";
import { formatDate, pluralize } from "../lib/format";
import type { BallotView, IdentityAttestationResponse, PollResponse } from "../lib/types";

type LoadStatus = "loading" | "ready" | "not-found" | "error";
type CopyState = "idle" | "copied" | "failed";

interface PollPageProps {
  pollId: string;
  navigate: Navigate;
}

export function PollPage({ pollId, navigate }: PollPageProps) {
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<PollResponse | null>(null);
  const [ballot, setBallot] = useState<BallotView | null>(null);
  const [loadError, setLoadError] = useState("");

  const [votingBusy, setVotingBusy] = useState(false);
  const [voteError, setVoteError] = useState<string | null>(null);
  const [justVoted, setJustVoted] = useState(false);
  const [voteConflict, setVoteConflict] = useState(false);

  const [hostBusy, setHostBusy] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);

  const [identity, setIdentity] = useState<IdentityAttestationResponse | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [sealing, setSealing] = useState(false);
  const [sealError, setSealError] = useState<string | null>(null);

  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<CopyState>("idle");

  useEffect(() => {
    let active = true;
    setStatus("loading");
    setLoadError("");
    (async () => {
      try {
        const [pollResponse, ballotResponse] = await Promise.all([
          fetchPoll(pollId),
          fetchMyBallot(pollId),
        ]);
        if (!active) return;
        setData(pollResponse);
        setBallot(ballotResponse.ballot);
        setStatus("ready");
      } catch (error) {
        if (!active) return;
        if (error instanceof ApiError && error.code === "poll_not_found") {
          setStatus("not-found");
        } else {
          setLoadError(error instanceof ApiError ? error.message : "Could not load this poll.");
          setStatus("error");
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [pollId, attempt]);

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      const [pollResponse, ballotResponse] = await Promise.all([
        fetchPoll(pollId),
        fetchMyBallot(pollId),
      ]);
      setData(pollResponse);
      setBallot(ballotResponse.ballot);
      setJustVoted(false);
    } catch (error) {
      if (error instanceof ApiError && error.code === "poll_not_found") {
        setStatus("not-found");
      } else {
        setRefreshError(error instanceof ApiError ? error.message : "Could not refresh the count.");
      }
    } finally {
      setRefreshing(false);
    }
  }

  async function handleVerify(handle: string) {
    if (verifying || votingBusy) return;
    setVerifying(true);
    setIdentityError(null);
    try {
      const response = await verifyIdentity(pollId, handle);
      setIdentity(response);
    } catch (error) {
      setIdentity(null);
      setIdentityError(
        error instanceof ApiError
          ? error.message
          : "Could not verify that GitHub account. Please try again.",
      );
    } finally {
      setVerifying(false);
    }
  }

  function clearIdentity() {
    setIdentity(null);
    setIdentityError(null);
  }

  async function handleCast(rankings: string[]) {
    if (votingBusy) return;
    setVotingBusy(true);
    setVoteError(null);
    try {
      const response = await castBallot(pollId, rankings, identity?.attestation);
      setBallot(response.ballot);
      setData((previous) =>
        previous
          ? {
              ...previous,
              ballotCount: response.ballotCount,
              verifiedBallotCount: response.verifiedBallotCount,
              results: response.results,
            }
          : previous,
      );
      setJustVoted(true);
      setVoteConflict(false);
      setIdentity(null);
      setIdentityError(null);
    } catch (error) {
      if (error instanceof ApiError && error.code === "already_voted") {
        setVoteConflict(true);
        let recovered = false;
        try {
          const [pollResponse, mine] = await Promise.all([fetchPoll(pollId), fetchMyBallot(pollId)]);
          setData(pollResponse);
          setBallot(mine.ballot);
          recovered = mine.ballot !== null;
        } catch {
          // Keep the current view and explain below.
        }
        if (!recovered) setVoteError(error.message);
      } else if (error instanceof ApiError && error.code === "poll_closed") {
        setVoteError(error.message);
        try {
          setData(await fetchPoll(pollId));
        } catch {
          // Keep the current view; the message already explains the poll closed.
        }
      } else {
        if (
          error instanceof ApiError &&
          (error.code === "attestation_expired" ||
            error.code === "attestation_mismatch" ||
            error.code === "invalid_attestation" ||
            error.code === "identity_in_use")
        ) {
          // The attached identity proof can't be used for this ballot; drop it
          // so the voter can verify again or cast without it.
          setIdentity(null);
        }
        setVoteError(
          error instanceof ApiError
            ? error.message
            : "Your ballot could not be cast. Please try again.",
        );
      }
    } finally {
      setVotingBusy(false);
    }
  }

  async function handleToggleStatus() {
    if (!data || hostBusy) return;
    const nextStatus = data.poll.status === "open" ? "closed" : "open";
    setHostBusy(true);
    setHostError(null);
    setSealError(null);
    try {
      const updated = await updatePollStatus(pollId, nextStatus);
      setData(updated);
    } catch (error) {
      setHostError(
        error instanceof ApiError ? error.message : "Could not update the poll. Please try again.",
      );
    } finally {
      setHostBusy(false);
    }
  }

  async function handleSeal() {
    if (!data || sealing || hostBusy) return;
    setSealing(true);
    setSealError(null);
    try {
      const sealed = await sealResult(pollId);
      setData((previous) => (previous ? { ...previous, resultAttestation: sealed } : previous));
    } catch (error) {
      setSealError(
        error instanceof ApiError
          ? error.message
          : "Could not seal the result with Primus zkTLS. Please try again.",
      );
    } finally {
      setSealing(false);
    }
  }

  async function handleCopy() {
    const url = window.location.href;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const area = document.createElement("textarea");
        area.value = url;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.top = "0";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        ok = document.execCommand("copy");
        document.body.removeChild(area);
      } catch {
        ok = false;
      }
    }
    setCopyState(ok ? "copied" : "failed");
    window.setTimeout(() => setCopyState("idle"), 2200);
  }

  if (status === "loading") {
    return (
      <div className="poll-page">
        <div className="poll-loading" role="status">
          <LoaderCircle size={19} className="spin" aria-hidden="true" /> Loading poll…
        </div>
      </div>
    );
  }

  if (status === "not-found") {
    return (
      <div className="poll-page">
        <div className="card state-card">
          <p className="eyebrow">404 · Poll not found</p>
          <h1 className="state-title">This poll isn’t on the ballot.</h1>
          <p className="state-text">
            The code may be mistyped or the poll was removed. Head back to the list to see what’s open, or
            start a poll of your own.
          </p>
          <div className="state-actions">
            <AppLink href="/" navigate={navigate} className="btn btn-primary">
              <ArrowLeft size={16} aria-hidden="true" /> Back to all polls
            </AppLink>
          </div>
        </div>
      </div>
    );
  }

  if (status === "error" || !data) {
    return (
      <div className="poll-page">
        <div className="card state-card">
          <p className="eyebrow">Something went wrong</p>
          <h1 className="state-title">We couldn’t load this poll.</h1>
          <p className="state-text">
            {loadError || "The Quorum server didn’t answer. Check your connection and try again."}
          </p>
          <div className="state-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setAttempt((count) => count + 1)}
            >
              <RefreshCw size={16} aria-hidden="true" /> Try again
            </button>
            <AppLink href="/" navigate={navigate} className="btn btn-ghost">
              <ArrowLeft size={16} aria-hidden="true" /> All polls
            </AppLink>
          </div>
        </div>
      </div>
    );
  }

  const poll = data.poll;
  const isHost = getAdminToken(pollId) !== null;
  const canVote = poll.status === "open" && ballot === null;
  const isClosedNotVoted = poll.status === "closed" && ballot === null;

  return (
    <div className="poll-page">
      <AppLink href="/" navigate={navigate} className="back-link">
        <ArrowLeft size={15} aria-hidden="true" /> All polls
      </AppLink>

      <header className="poll-header">
        <div className="poll-header-main">
          <div className="poll-badges">
            {poll.status === "open" ? (
              <span className="chip chip-open">
                <span className="pulse-dot" aria-hidden="true" /> Voting open
              </span>
            ) : (
              <span className="chip chip-closed">
                <Lock size={13} aria-hidden="true" /> Voting closed
              </span>
            )}
            <span className="chip chip-ghost">
              <Clock size={13} aria-hidden="true" /> Created {formatDate(poll.createdAt)}
            </span>
          </div>
          <h1 className="poll-title">{poll.title}</h1>
          {poll.description ? <p className="poll-description">{poll.description}</p> : null}
          <p className="poll-meta">
            <span>
              <ListOrdered size={14} aria-hidden="true" /> {pluralize(poll.options.length, "option")}
            </span>
            <span>
              <Vote size={14} aria-hidden="true" /> {pluralize(data.ballotCount, "ballot")} counted
            </span>
            <span className="poll-code">poll / {poll.id}</span>
          </p>
        </div>
        <div className="poll-header-actions">
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={handleCopy}
            title="Copy this poll’s link to share"
          >
            {copyState === "copied" ? (
              <ClipboardCheck size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
            <span aria-live="polite">
              {copyState === "copied" ? "Link copied" : copyState === "failed" ? "Copy failed" : "Copy link"}
            </span>
          </button>
        </div>
      </header>

      <div className="poll-layout">
        <div className="poll-col">
          {canVote ? (
            <BallotCard
              poll={poll}
              busy={votingBusy}
              error={voteError}
              identity={identity}
              verifying={verifying}
              verifyError={identityError}
              onCast={handleCast}
              onVerify={handleVerify}
              onClearIdentity={clearIdentity}
            />
          ) : null}

          {ballot ? (
            <VotedCard
              poll={poll}
              ballot={ballot}
              justVoted={justVoted}
              conflict={voteConflict}
              ballotCount={data.ballotCount}
            />
          ) : null}

          {isClosedNotVoted ? <ClosedCard isHost={isHost} /> : null}

          {isHost ? (
            <HostCard
              poll={poll}
              busy={hostBusy}
              error={hostError}
              sealing={sealing}
              sealError={sealError}
              resultAttestation={data.resultAttestation}
              onToggle={handleToggleStatus}
              onSeal={handleSeal}
            />
          ) : null}

          {!isHost && canVote ? (
            <p className="host-note">
              <Lock size={14} aria-hidden="true" />
              <span>
                Only the browser that created a poll holds its host key.{" "}
                <AppLink href="/" navigate={navigate} className="text-link">
                  Start your own poll
                </AppLink>{" "}
                to try closing one.
              </span>
            </p>
          ) : null}
        </div>

        <div className="poll-col">
          <ResultsCard
            poll={poll}
            results={data.results}
            ballotCount={data.ballotCount}
            verifiedBallotCount={data.verifiedBallotCount}
            resultAttestation={data.resultAttestation}
            refreshing={refreshing}
            notice={refreshError}
            onRefresh={refresh}
          />
        </div>
      </div>
    </div>
  );
}
