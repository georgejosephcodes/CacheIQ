import { SignIn, SignUp } from '@clerk/react';
import { BrandMark, Kbd } from './ui.jsx';

export const CLERK_DARK_APPEARANCE = {
  variables: {
    colorPrimary: '#ffffff',
    colorTextOnPrimaryBackground: '#000000',
    colorBackground: '#101111',
    colorInputBackground: '#07080a',
    colorInputText: '#ffffff',
    colorText: '#f4f4f6',
    colorTextSecondary: '#9c9c9d',
    colorNeutral: '#cdcdcd',
    colorDanger: '#ff6363',
    borderRadius: '8px',
    fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
  },
  elements: {
    rootBox: {
      width: '100%',
      maxWidth: '400px',
    },
    cardBox: {
      width: '100%',
      boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08), 0 32px 80px rgba(0, 0, 0, 0.78)',
      border: '1px solid #242728',
      borderRadius: '14px',
    },
    card: {
      backgroundColor: '#101111',
    },
    headerTitle: {
      fontSize: '1.25rem',
      fontWeight: '600',
      letterSpacing: '-0.025em',
      color: '#ffffff',
    },
    headerSubtitle: {
      color: '#9c9c9d',
    },
    socialButtonsBlockButton: {
      backgroundColor: '#161719',
      border: '1px solid #242728',
      color: '#ffffff',
    },
    dividerLine: {
      backgroundColor: '#242728',
    },
    dividerText: {
      color: '#8a8f98',
    },
    formFieldInput: {
      backgroundColor: '#07080a',
      border: '1px solid #242728',
      color: '#ffffff',
    },
    formButtonPrimary: {
      backgroundColor: '#ffffff',
      color: '#000000',
      fontWeight: '600',
    },
    footerActionLink: {
      color: '#ff6363',
      fontWeight: '600',
    },
  },
};

function AuthHeader({ showLinks = true }) {
  return (
    <header className="auth-topbar">
      <a className="brand" href="#/ask">
        <BrandMark />
        <span>CacheIQ</span>
      </a>
      {showLinks ? (
        <nav className="auth-nav-links" aria-label="Public pages">
          <a href="#/architecture">Architecture</a>
          <a href="#/single-flight">Single-Flight</a>
          <a href="#/engineering">Engineering</a>
        </nav>
      ) : null}
    </header>
  );
}

function AuthTracePreview() {
  return (
    <div className="auth-mockup" aria-hidden="true">
      <div className="auth-mockup-bar">
        <span className="mockup-dots"><i /><i /><i /></span>
        <span className="mockup-title">POST /api/chat · trace preview</span>
        <Kbd>↵</Kbd>
      </div>
      <div className="auth-mockup-query">
        <span className="mockup-prompt">“What is your refund policy?”</span>
        <span className="mockup-latency" data-layer="exact">2 ms</span>
      </div>
      <ol className="auth-mockup-steps">
        <li data-state="hit">
          <i className="m-dot" />
          <span>Redis exact match</span>
          <code>SHA-256 · HIT</code>
        </li>
        <li data-state="skip">
          <i className="m-dot" />
          <span>Single-flight &amp; embedding</span>
          <code>SKIPPED</code>
        </li>
        <li data-state="skip">
          <i className="m-dot" />
          <span>pgvector HNSW &amp; Gemini</span>
          <code>0 TOKENS</code>
        </li>
      </ol>
    </div>
  );
}

export function MissingClerkConfig() {
  return (
    <div className="auth-shell">
      <AuthHeader />
      <main id="main" className="auth-main auth-main-single" tabIndex={-1}>
        <section className="auth-setup-card" role="alert">
          <h1>Clerk publishable key is missing</h1>
          <p>
            Add <code>VITE_CLERK_PUBLISHABLE_KEY</code> to <code>frontend/.env</code> (and set{' '}
            <code>CLERK_PUBLISHABLE_KEY</code> + <code>CLERK_SECRET_KEY</code> in <code>backend/.env</code>),
            then restart the dev server or rebuild.
          </p>
          <div className="action-row">
            <a className="btn primary" href="#/architecture">View Architecture</a>
            <a className="btn" href="#/single-flight">Single-Flight</a>
            <a className="btn" href="#/engineering">Engineering</a>
          </div>
        </section>
      </main>
    </div>
  );
}

export function ClerkAuthShell({ notice = '', initialMode = 'signin', renderWidget = true }) {
  const isSignUp = initialMode === 'signup';

  return (
    <div className="auth-shell">
      <div className="hero-beams" aria-hidden="true">
        <span className="beam beam-1" />
        <span className="beam beam-2" />
        <span className="beam-glow" />
      </div>
      <AuthHeader />

      <main id="main" className="auth-main" tabIndex={-1}>
        <section className="auth-story">
          <h1>Turn repeated LLM calls into 2 ms cache hits</h1>
          <p>
            Exact-match Redis runs before local MiniLM embedding, pgvector catches reworded
            questions with HNSW search, and BullMQ workers keep ingestion off the request path.
          </p>

          <AuthTracePreview />

          <div className="auth-spec-list" aria-label="Core architecture highlights">
            <div className="auth-spec">
              <strong data-accent="exact">Redis exact match</strong>
              <span>SHA-256 + kb_version lookup (~2 ms p50 benchmark)</span>
            </div>
            <div className="auth-spec">
              <strong data-accent="similar">pgvector semantic cache</strong>
              <span>Local 384-dim HNSW search (~16 ms p50 benchmark)</span>
            </div>
            <div className="auth-spec">
              <strong data-accent="lock">Stampede &amp; RAG guard</strong>
              <span>Single-flight SET NX EX locks + fenced top-K chunks</span>
            </div>
            <div className="auth-spec">
              <strong>Isolated workspace</strong>
              <span>Per-user Clerk namespace for documents, cache, and jobs</span>
            </div>
          </div>

          <p className="auth-footnote">
            Explore <a href="#/architecture">Architecture</a>,{' '}
            <a href="#/single-flight">Single-Flight</a>, and{' '}
            <a href="#/engineering">Engineering</a> without signing in.
          </p>
        </section>

        <div className="auth-widget">
          {notice ? <p className="notice bad auth-notice" role="alert">{notice}</p> : null}
          {renderWidget ? (
            isSignUp ? (
              <SignUp routing="virtual" appearance={CLERK_DARK_APPEARANCE} />
            ) : (
              <SignIn routing="virtual" appearance={CLERK_DARK_APPEARANCE} />
            )
          ) : (
            <div className="auth-setup-card">
              <p className="help">Clerk {isSignUp ? 'sign-up' : 'sign-in'} widget renders here.</p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
