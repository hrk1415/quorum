import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Plus } from "lucide-react";
import { AppLink, type Navigate } from "./components/AppLink";
import { Home } from "./pages/Home";
import { PollPage } from "./pages/PollPage";

type Route = { name: "home" } | { name: "poll"; id: string } | { name: "notFound" };

function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

function parseRoute(pathname: string): Route {
  const path = normalizePath(pathname);
  if (path === "/") return { name: "home" };
  const match = /^\/poll\/([^/]+)$/.exec(path);
  if (match) {
    try {
      return { name: "poll", id: decodeURIComponent(match[1]) };
    } catch {
      return { name: "notFound" };
    }
  }
  return { name: "notFound" };
}

function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <rect width="40" height="40" rx="11" fill="#14213a" />
      <rect x="7" y="8.5" width="6" height="6" rx="2" fill="#f4c14d" />
      <rect x="16" y="9.5" width="17" height="4" rx="2" fill="#fff7ea" />
      <rect x="7" y="17" width="6" height="6" rx="2" fill="#e0522d" />
      <rect x="16" y="18" width="12" height="4" rx="2" fill="#fff7ea" />
      <rect x="7" y="25.5" width="6" height="6" rx="2" fill="#2f9d94" />
      <rect x="16" y="26.5" width="14" height="4" rx="2" fill="#fff7ea" />
    </svg>
  );
}

export default function App() {
  const [path, setPath] = useState(() => normalizePath(window.location.pathname));

  useEffect(() => {
    const onPop = () => setPath(normalizePath(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = useCallback<Navigate>((to) => {
    const target = normalizePath(to);
    if (target !== normalizePath(window.location.pathname)) {
      window.history.pushState(null, "", target);
      setPath(target);
      window.scrollTo(0, 0);
    }
  }, []);

  const route = parseRoute(path);

  let page;
  if (route.name === "home") {
    page = <Home navigate={navigate} />;
  } else if (route.name === "poll") {
    page = <PollPage key={route.id} pollId={route.id} navigate={navigate} />;
  } else {
    page = (
      <div className="page">
        <div className="card state-card">
          <p className="eyebrow">404 · Off the ballot</p>
          <h1 className="state-title">This page isn't on the ballot</h1>
          <p className="state-text">The link may be mistyped, or the page has moved. Head back to the polls to keep counting.</p>
          <div className="state-actions">
            <AppLink href="/" navigate={navigate} className="btn btn-primary">
              Back to all polls
            </AppLink>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="header-inner">
          <AppLink href="/" navigate={navigate} className="brand" aria-label="Quorum — home">
            <BrandMark />
            <span className="brand-copy">
              <span className="brand-name">Quorum</span>
              <span className="brand-tagline">Ranked-choice polls, counted in the open</span>
            </span>
          </AppLink>
          <nav className="header-nav" aria-label="Primary">
            {route.name === "home" ? (
              <>
                <a className="nav-link" href="#polls">
                  Browse polls
                </a>
                <a className="nav-link nav-link-accent" href="#create-poll">
                  <Plus size={15} aria-hidden="true" /> New poll
                </a>
              </>
            ) : (
              <AppLink href="/" navigate={navigate} className="nav-link">
                <ArrowLeft size={15} aria-hidden="true" /> All polls
              </AppLink>
            )}
          </nav>
        </div>
      </header>

      <main id="main" className="site-main">
        {page}
      </main>

      <footer className="site-footer">
        <div className="footer-inner">
          <span>
            <strong>Quorum</strong> — instant-runoff polls with the receipts: every round, transfer and tie-break in
            plain sight.
          </span>
          <span className="footer-meta">
            Developer: <strong>Hasinur</strong> · X:{" "}
            <a href="https://x.com/hasinur1995" target="_blank" rel="noreferrer noopener">
              @hasinur1995
            </a>{" "}
            · GitHub:{" "}
            <a href="https://github.com/hrk1415" target="_blank" rel="noreferrer noopener">
              github.com/hrk1415
            </a>
          </span>
        </div>
      </footer>
    </div>
  );
}
