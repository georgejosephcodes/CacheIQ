import { Component, memo, useEffect, useRef, useState } from 'react';
import { AXIS_TICKS, LAYERS, logPosition } from '../trace.js';

export const BrandMark = () => (
  <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true">
    <rect className="bm-l1" x="2" y="3.5" width="20" height="4" rx="1.2" />
    <rect className="bm-l2" x="2" y="10" width="13.5" height="4" rx="1.2" />
    <rect className="bm-l3" x="2" y="16.5" width="7.5" height="4" rx="1.2" />
  </svg>
);

export function NavIcon({ page }) {
  const props = {
    viewBox: '0 0 20 20',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  };
  switch (page) {
    case 'overview':
      return (
        <svg {...props}>
          <rect x="2.75" y="2.75" width="6" height="6" rx="1.5" />
          <rect x="11.25" y="2.75" width="6" height="6" rx="1.5" />
          <rect x="2.75" y="11.25" width="6" height="6" rx="1.5" />
          <rect x="11.25" y="11.25" width="6" height="6" rx="1.5" />
        </svg>
      );
    case 'ask':
      return (
        <svg {...props}>
          <path d="M5 6.5l3.5 3.5L5 13.5M10.5 13.5H15" />
          <rect x="2.5" y="3" width="15" height="14" rx="2.5" />
        </svg>
      );
    case 'performance':
      return (
        <svg {...props}>
          <path d="M3 14.5l4-4 3 2.5 5-6 2 2" />
          <path d="M3 17h14" />
        </svg>
      );
    case 'documents':
      return (
        <svg {...props}>
          <path d="M5.5 2.75h6l4 4v10.5h-10z" />
          <path d="M11.5 2.75v4h4M8 10.5h4M8 13.5h4" />
        </svg>
      );
    case 'cache':
      return (
        <svg {...props}>
          <path d="M10 2.75l7 3.5-7 3.5-7-3.5z" />
          <path d="M3 10l7 3.5 7-3.5" />
          <path d="M3 13.75l7 3.5 7-3.5" />
        </svg>
      );
    case 'jobs':
      return (
        <svg {...props}>
          <path d="M3 5.5h8.5M3 10h6.5M3 14.5h5" />
          <path d="M11.5 13.25l2 2 3.75-4.25" />
        </svg>
      );
    case 'architecture':
      return (
        <svg {...props}>
          <rect x="2.5" y="3" width="4.5" height="4.5" rx="1" />
          <rect x="13" y="3" width="4.5" height="4.5" rx="1" />
          <rect x="7.75" y="12.5" width="4.5" height="4.5" rx="1" />
          <path d="M7 5.25h6M10 5.25v7.25" />
        </svg>
      );
    case 'single-flight':
      return (
        <svg {...props}>
          <path d="M3 5.5h5.5M3 10h5.5M3 14.5h5.5" />
          <circle cx="11.5" cy="10" r="2.25" />
          <path d="M13.75 10H17.5" />
        </svg>
      );
    case 'engineering':
      return (
        <svg {...props}>
          <path d="M6.5 6.5L3 10l3.5 3.5M13.5 6.5L17 10l-3.5 3.5M11 4.5l-2 11" />
        </svg>
      );
    default:
      return null;
  }
}

export function Kbd({ children }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function StatusDot({ state = 'none', label }) {
  return (
    <span className="status-indicator" data-state={state}>
      <i className="status-dot" aria-hidden="true" />
      {label ? <span>{label}</span> : null}
    </span>
  );
}

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <section className="boundary-fallback" role="alert">
          <div className="surface-card">
            <h2>Something went wrong while rendering this view</h2>
            <p className="help">Reloading the page usually clears this. Your backend data is unaffected.</p>
            <div className="action-row">
              <button
                type="button"
                className="btn primary"
                onClick={() => this.setState({ error: null })}
              >
                Try again
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => window.location.reload()}
              >
                Reload page
              </button>
            </div>
          </div>
        </section>
      );
    }
    return this.props.children;
  }
}

export function ConfirmButton({
  label,
  small = false,
  question,
  confirmLabel = 'Confirm',
  busyLabel = 'Working…',
  disabled = false,
  onConfirm,
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef(null);
  const triggerRef = useRef(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      cancelRef.current?.focus();
    } else if (!open && wasOpenRef.current) {
      triggerRef.current?.focus();
    }
    wasOpenRef.current = open;
  }, [open]);

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const size = small ? ' small' : '';

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        className={`btn${size}`}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
    );
  }

  return (
    <div
      className="confirm"
      role="group"
      aria-label={question || `Confirm ${label}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) setOpen(false);
      }}
    >
      {question ? <span className="confirm-text">{question}</span> : null}
      <button
        type="button"
        className={`btn danger${size}`}
        disabled={busy}
        onClick={handleConfirm}
      >
        {busy ? busyLabel : confirmLabel}
      </button>
      <button
        ref={cancelRef}
        type="button"
        className={`btn${size}`}
        disabled={busy}
        onClick={() => setOpen(false)}
      >
        Cancel
      </button>
    </div>
  );
}

export function LayerBadge({ layer, subtle = false }) {
  if (!layer) return null;
  const label = LAYERS[layer] ?? layer;
  return (
    <span className={`pill${subtle ? ' subtle' : ''}`} data-layer={layer}>
      <i className="key" aria-hidden="true" />
      {label}
    </span>
  );
}

export function KindBadge({ kind }) {
  const map = {
    measured: ['measured', 'Measured'],
    estimated: ['estimated', 'Estimated'],
    simulated: ['simulated', 'Simulation'],
    static: ['static', 'Benchmark'],
  };
  const [cls, label] = map[kind] ?? ['measured', 'Measured'];
  return <span className={`kind-badge ${cls}`}>{label}</span>;
}

export const Scale = memo(function Scale({ ms, layer }) {
  return (
    <div className="scale" data-layer={layer} aria-hidden="true">
      {AXIS_TICKS.map(([at]) => (
        <i key={at} style={{ left: `${logPosition(at)}%` }} />
      ))}
      <b style={{ left: `${logPosition(ms)}%` }} />
    </div>
  );
});

export const AxisTicks = memo(function AxisTicks() {
  return (
    <div className="ticks" aria-hidden="true">
      {AXIS_TICKS.map(([at, label]) => (
        <span key={at} style={{ left: `${logPosition(at)}%` }}>{label}</span>
      ))}
    </div>
  );
});

export function LoadingBlock({ label = 'Loading…' }) {
  return (
    <div className="loading-block" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
