import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CircleAlert,
  Clock,
  ListOrdered,
  LoaderCircle,
  Plus,
  RefreshCw,
  Trophy,
  Vote,
  X,
} from "lucide-react";
import { AppLink, type Navigate } from "../components/AppLink";
import { ApiError, createPoll, fetchPolls, setAdminToken } from "../lib/api";
import { formatDate, formatShare, optionColor, pluralize } from "../lib/format";
import type { CreatePollInput, PollSummary } from "../lib/types";

const TITLE_MIN = 3;
const TITLE_MAX = 90;
const DESCRIPTION_MAX = 280;
const OPTIONS_MIN = 2;
const OPTIONS_MAX = 12;
const OPTION_LABEL_MAX = 60;

const OPTION_PLACEHOLDERS = [
  "e.g. Lisbon",
  "e.g. Kyoto",
  "e.g. Reykjavík",
  "e.g. Cape Town",
  "Add another option",
];

const SAMPLE_BARS = [
  { label: "Dosa", votes: 9, share: 9 / 17, color: optionColor(0) },
  { label: "Tacos", votes: 8, share: 8 / 17, color: optionColor(1) },
];

type IssueField = "title" | "description" | "options";

interface FormIssue {
  message: string;
  field?: IssueField;
}

interface OptionDraft {
  key: string;
  value: string;
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function asIssueField(field: string | undefined): IssueField | undefined {
  return field === "title" || field === "description" || field === "options" ? field : undefined;
}

function validateDraft(
  rawTitle: string,
  rawDescription: string,
  rawOptions: string[],
): { ok: true; value: CreatePollInput } | ({ ok: false } & FormIssue) {
  const title = collapseSpaces(rawTitle);
  if (title.length < TITLE_MIN) {
    return { ok: false, field: "title", message: `The title needs at least ${TITLE_MIN} characters.` };
  }
  if (title.length > TITLE_MAX) {
    return { ok: false, field: "title", message: `Keep the title to ${TITLE_MAX} characters or fewer.` };
  }

  const description = collapseSpaces(rawDescription);
  if (description.length > DESCRIPTION_MAX) {
    return {
      ok: false,
      field: "description",
      message: `Keep the description to ${DESCRIPTION_MAX} characters or fewer.`,
    };
  }

  if (rawOptions.length < OPTIONS_MIN || rawOptions.length > OPTIONS_MAX) {
    return { ok: false, field: "options", message: `Add between ${OPTIONS_MIN} and ${OPTIONS_MAX} options.` };
  }

  const options: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < rawOptions.length; index++) {
    const label = collapseSpaces(rawOptions[index]);
    if (!label) {
      return {
        ok: false,
        field: "options",
        message: `Option ${index + 1} is empty. Fill it in or remove it.`,
      };
    }
    if (label.length > OPTION_LABEL_MAX) {
      return {
        ok: false,
        field: "options",
        message: `Option ${index + 1} is too long — keep each option to ${OPTION_LABEL_MAX} characters or fewer.`,
      };
    }
    const dedupeKey = label.toLowerCase();
    if (seen.has(dedupeKey)) {
      return {
        ok: false,
        field: "options",
        message: `"${label}" appears more than once. Every option needs a distinct name.`,
      };
    }
    seen.add(dedupeKey);
    options.push(label);
  }

  return { ok: true, value: { title, description, options } };
}

function SampleCount() {
  return (
    <aside className="hero-card" aria-label="Sample round-by-round count">
      <div className="sample-card">
        <div className="sample-top">
          <span className="chip chip-ghost">Sample · Round 2 of 2</span>
          <span className="chip chip-gold">
            <Trophy size={13} aria-hidden="true" /> Dosa wins
          </span>
        </div>
        <h2 className="sample-title">Friday team lunch</h2>
        <div className="sample-bars">
          {SAMPLE_BARS.map((item) => (
            <div className="sample-bar" key={item.label}>
              <div className="sample-bar-top">
                <span className="sample-bar-name">
                  <span className="option-dot" style={{ background: item.color }} />
                  {item.label}
                </span>
                <span className="sample-bar-num">
                  {item.votes} votes · {formatShare(item.share)}
                </span>
              </div>
              <div className="sample-track">
                <span
                  className="sample-fill"
                  style={{ width: `${item.share * 100}%`, background: item.color }}
                />
                <span className="sample-marker" style={{ left: `${(9 / 17) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
        <p className="sample-note">
          No one reached 9 in round 1, so Udon’s 4 votes moved to their next choices. Dosa’s 9 of 17 is a
          majority — the dashed line marks the winning post.
        </p>
      </div>
    </aside>
  );
}

function PollCard({ poll, navigate }: { poll: PollSummary; navigate: Navigate }) {
  return (
    <AppLink
      href={`/poll/${encodeURIComponent(poll.id)}`}
      navigate={navigate}
      className={`poll-card${poll.status === "closed" ? " is-closed" : ""}`}
    >
      <div className="poll-card-top">
        {poll.status === "open" ? (
          <span className="chip chip-open">
            <span className="pulse-dot" aria-hidden="true" /> Voting open
          </span>
        ) : (
          <span className="chip chip-closed">Voting closed</span>
        )}
        <span className="poll-card-date">
          <Clock size={13} aria-hidden="true" /> {formatDate(poll.createdAt)}
        </span>
      </div>
      <h3 className="poll-card-title">{poll.title}</h3>
      {poll.description ? <p className="poll-card-desc">{poll.description}</p> : null}
      <div className="poll-card-foot">
        <span className="poll-card-stats">
          <span>
            <ListOrdered size={14} aria-hidden="true" /> {pluralize(poll.optionCount, "option")}
          </span>
          <span>
            <Vote size={14} aria-hidden="true" /> {pluralize(poll.ballotCount, "ballot")}
          </span>
        </span>
        <span className="poll-card-arrow" aria-hidden="true">
          <ArrowUpRight size={17} />
        </span>
      </div>
    </AppLink>
  );
}

export function Home({ navigate }: { navigate: Navigate }) {
  const [polls, setPolls] = useState<PollSummary[]>([]);
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">("loading");
  const [listError, setListError] = useState("");
  const [listAttempt, setListAttempt] = useState(0);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [options, setOptions] = useState<OptionDraft[]>([
    { key: "opt-1", value: "" },
    { key: "opt-2", value: "" },
  ]);
  const nextOptionKey = useRef(3);
  const [formIssue, setFormIssue] = useState<FormIssue | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let active = true;
    setListStatus("loading");
    fetchPolls()
      .then((response) => {
        if (!active) return;
        setPolls(response.polls);
        setListError("");
        setListStatus("ready");
      })
      .catch((error: unknown) => {
        if (!active) return;
        setListError(error instanceof ApiError ? error.message : "Could not load polls. Please try again.");
        setListStatus("error");
      });
    return () => {
      active = false;
    };
  }, [listAttempt]);

  const titleIssue = formIssue?.field === "title" ? formIssue.message : null;
  const descriptionIssue = formIssue?.field === "description" ? formIssue.message : null;
  const optionsIssue = formIssue?.field === "options" ? formIssue.message : null;
  const generalIssue = formIssue && !formIssue.field ? formIssue.message : null;

  function updateTitle(value: string) {
    setTitle(value);
    if (formIssue?.field === "title") setFormIssue(null);
  }

  function updateDescription(value: string) {
    setDescription(value);
    if (formIssue?.field === "description") setFormIssue(null);
  }

  function updateOption(index: number, value: string) {
    setOptions((previous) => previous.map((item, i) => (i === index ? { ...item, value } : item)));
    if (formIssue?.field === "options") setFormIssue(null);
  }

  function addOption() {
    setOptions((previous) =>
      previous.length >= OPTIONS_MAX
        ? previous
        : [...previous, { key: `opt-${nextOptionKey.current++}`, value: "" }],
    );
    if (formIssue?.field === "options") setFormIssue(null);
  }

  function removeOption(index: number) {
    setOptions((previous) => (previous.length <= OPTIONS_MIN ? previous : previous.filter((_, i) => i !== index)));
    if (formIssue?.field === "options") setFormIssue(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    const checked = validateDraft(
      title,
      description,
      options.map((option) => option.value),
    );
    if (!checked.ok) {
      setFormIssue({ field: checked.field, message: checked.message });
      return;
    }
    setFormIssue(null);
    setCreating(true);
    try {
      const created = await createPoll(checked.value);
      setAdminToken(created.poll.id, created.adminToken);
      navigate(`/poll/${encodeURIComponent(created.poll.id)}`);
    } catch (error) {
      if (error instanceof ApiError) {
        setFormIssue({ message: error.message, field: asIssueField(error.field) });
      } else {
        setFormIssue({ message: "Could not create the poll. Please try again." });
      }
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="home">
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="eyebrow eyebrow-pill">
            <span className="eyebrow-dot" aria-hidden="true" /> Ranked-choice polls · no accounts
          </p>
          <h1 className="hero-title" id="hero-title">
            Find the option a room can <em>actually agree on.</em>
          </h1>
          <p className="hero-lede">
            Quorum runs instant-runoff polls in your browser: rank the options, share one link, and watch
            every elimination and transfer add up round by round.
          </p>
          <div className="hero-actions">
            <a className="btn btn-primary" href="#create-poll">
              Create a poll <Plus size={17} aria-hidden="true" />
            </a>
            <a className="btn btn-ghost" href="#polls">
              Browse polls <ArrowRight size={17} aria-hidden="true" />
            </a>
          </div>
          <ul className="hero-proof">
            <li>
              <Check size={15} aria-hidden="true" /> One ballot per browser
            </li>
            <li>
              <Check size={15} aria-hidden="true" /> Transfers shown round by round
            </li>
            <li>
              <Check size={15} aria-hidden="true" /> Data stays on your server
            </li>
          </ul>
        </div>
        <SampleCount />
      </section>

      <section className="section" id="polls" aria-labelledby="polls-title">
        <div className="section-head">
          <div>
            <p className="eyebrow">Live on this server</p>
            <h2 className="section-title" id="polls-title">
              Polls on the ballot
            </h2>
          </div>
          {listStatus === "ready" ? (
            <span className="section-count">{pluralize(polls.length, "poll")}</span>
          ) : null}
        </div>

        {listStatus === "loading" ? (
          <div className="list-state" role="status">
            <LoaderCircle size={18} className="spin" aria-hidden="true" />
            <p>Loading polls…</p>
          </div>
        ) : null}

        {listStatus === "error" ? (
          <div className="list-state" role="alert">
            <CircleAlert size={18} aria-hidden="true" />
            <p>{listError}</p>
            <button type="button" className="btn btn-small btn-ghost" onClick={() => setListAttempt((n) => n + 1)}>
              <RefreshCw size={14} aria-hidden="true" /> Try again
            </button>
          </div>
        ) : null}

        {listStatus === "ready" && polls.length === 0 ? (
          <div className="list-state">
            <Vote size={18} aria-hidden="true" />
            <p>No polls yet. Start the first one below — it takes about a minute.</p>
            <a className="btn btn-small btn-primary" href="#create-poll">
              <Plus size={15} aria-hidden="true" /> New poll
            </a>
          </div>
        ) : null}

        {listStatus === "ready" && polls.length > 0 ? (
          <div className="poll-grid">
            {polls.map((poll) => (
              <PollCard key={poll.id} poll={poll} navigate={navigate} />
            ))}
          </div>
        ) : null}
      </section>

      <section className="create-band" id="create-poll" aria-labelledby="create-title">
        <div className="create-grid">
          <form className="card create-card" onSubmit={handleSubmit} noValidate aria-labelledby="create-title">
            <div className="card-head">
              <p className="eyebrow">Start a count</p>
              <h2 className="card-title" id="create-title">
                Create a poll
              </h2>
              <p className="card-sub">
                Give people something to rank. You’ll get a short link to share and a host key for closing
                voting later.
              </p>
            </div>

            {generalIssue ? (
              <div className="alert alert-error" role="alert">
                <CircleAlert size={17} aria-hidden="true" />
                <span>{generalIssue}</span>
              </div>
            ) : null}

            <label className="field" htmlFor="poll-title">
              <span className="field-label">
                Title <span className="field-hint">3–90 characters</span>
              </span>
              <input
                id="poll-title"
                className={`input${titleIssue ? " is-invalid" : ""}`}
                value={title}
                onChange={(event) => updateTitle(event.target.value)}
                placeholder="Where should the next team offsite be?"
                maxLength={TITLE_MAX}
                autoComplete="off"
                aria-invalid={titleIssue ? true : undefined}
                aria-describedby={titleIssue ? "poll-title-error" : undefined}
              />
              {titleIssue ? (
                <span className="field-error" id="poll-title-error">
                  <CircleAlert size={13} aria-hidden="true" /> {titleIssue}
                </span>
              ) : null}
            </label>

            <label className="field" htmlFor="poll-description">
              <span className="field-label">
                Description <span className="field-hint">optional · up to {DESCRIPTION_MAX} characters</span>
              </span>
              <textarea
                id="poll-description"
                className={`input${descriptionIssue ? " is-invalid" : ""}`}
                value={description}
                onChange={(event) => updateDescription(event.target.value)}
                placeholder="One line of context so voters know what’s at stake."
                rows={3}
                maxLength={DESCRIPTION_MAX}
                aria-invalid={descriptionIssue ? true : undefined}
                aria-describedby={descriptionIssue ? "poll-description-error" : undefined}
              />
              {descriptionIssue ? (
                <span className="field-error" id="poll-description-error">
                  <CircleAlert size={13} aria-hidden="true" /> {descriptionIssue}
                </span>
              ) : null}
            </label>

            <div className="field options-field" role="group" aria-labelledby="poll-options-label">
              <span className="field-label" id="poll-options-label">
                Options <span className="field-hint">2–12 · distinct names</span>
              </span>
              <ol className="option-inputs">
                {options.map((option, index) => (
                  <li key={option.key} className="option-input-row">
                    <span className="option-index" aria-hidden="true">
                      {index + 1}
                    </span>
                    <input
                      className="input option-input"
                      value={option.value}
                      onChange={(event) => updateOption(index, event.target.value)}
                      placeholder={OPTION_PLACEHOLDERS[index] ?? "Add another option"}
                      maxLength={OPTION_LABEL_MAX}
                      autoComplete="off"
                      aria-label={`Option ${index + 1}`}
                      aria-invalid={optionsIssue ? true : undefined}
                      aria-describedby={optionsIssue ? "poll-options-error" : undefined}
                    />
                    <button
                      type="button"
                      className="icon-btn icon-btn-quiet icon-btn-remove"
                      onClick={() => removeOption(index)}
                      disabled={options.length <= OPTIONS_MIN}
                      aria-label={`Remove option ${index + 1}`}
                      title={
                        options.length <= OPTIONS_MIN
                          ? "A poll needs at least two options"
                          : `Remove option ${index + 1}`
                      }
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ol>
              {optionsIssue ? (
                <span className="field-error" id="poll-options-error" role="alert">
                  <CircleAlert size={13} aria-hidden="true" /> {optionsIssue}
                </span>
              ) : null}
              <div className="option-actions">
                <button
                  type="button"
                  className="btn btn-small btn-ghost"
                  onClick={addOption}
                  disabled={options.length >= OPTIONS_MAX}
                >
                  <Plus size={15} aria-hidden="true" /> Add option
                </button>
                <span className="field-hint">
                  {options.length} of {OPTIONS_MAX}
                </span>
              </div>
            </div>

            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? (
                  <>
                    <LoaderCircle size={17} className="spin" aria-hidden="true" /> Creating…
                  </>
                ) : (
                  <>
                    Create poll &amp; open it <ArrowRight size={17} aria-hidden="true" />
                  </>
                )}
              </button>
              <span className="form-note">No sign-up. The host key stays in this browser.</span>
            </div>
          </form>

          <div className="steps-panel" aria-labelledby="steps-title">
            <p className="eyebrow">How it works</p>
            <h2 className="steps-title" id="steps-title">
              Ranked choice, without the black box.
            </h2>
            <ol className="steps-list">
              <li className="step">
                <span className="step-num" aria-hidden="true">
                  01
                </span>
                <div>
                  <h3 className="step-title">Rank what you can live with</h3>
                  <p className="step-text">
                    Add options to your ballot in order of preference and nudge them up or down. Leave
                    anything off that you’d rather not rank — but ranking more gives your vote more say.
                  </p>
                </div>
              </li>
              <li className="step">
                <span className="step-num" aria-hidden="true">
                  02
                </span>
                <div>
                  <h3 className="step-title">Share one short link</h3>
                  <p className="step-text">
                    Voters need no account. Each browser gets an anonymous token so it can look up its own
                    ballot and can’t vote twice in the same poll.
                  </p>
                </div>
              </li>
              <li className="step">
                <span className="step-num" aria-hidden="true">
                  03
                </span>
                <div>
                  <h3 className="step-title">Watch the transfers</h3>
                  <p className="step-text">
                    First choices are counted. If nobody has a strict majority, the last-place option is
                    eliminated and its ballots move to their next continuing choice — round after round.
                  </p>
                </div>
              </li>
              <li className="step">
                <span className="step-num" aria-hidden="true">
                  04
                </span>
                <div>
                  <h3 className="step-title">Close it when the room is in</h3>
                  <p className="step-text">
                    The host key is shown once and kept in the browser that made the poll. Use it to close
                    voting, or reopen it later without losing a single ballot.
                  </p>
                </div>
              </li>
            </ol>
          </div>
        </div>
      </section>
    </div>
  );
}
