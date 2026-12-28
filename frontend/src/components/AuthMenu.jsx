import { useEffect, useRef, useState } from 'react';
import { useClerk, useUser } from '@clerk/react';
import { removeStorage } from '../lib/hooks.js';

function getInitials(user) {
  const first = user?.firstName?.[0] ?? '';
  const last = user?.lastName?.[0] ?? '';
  if (first || last) return `${first}${last}`.toUpperCase();
  const label = user?.username || user?.primaryEmailAddress?.emailAddress || 'U';
  return label.slice(0, 2).toUpperCase();
}

export function AuthMenu({ placement = 'top' }) {
  const { isLoaded, isSignedIn, user } = useUser();
  const { signOut, openUserProfile } = useClerk();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const menuRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!menuRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!isLoaded || !isSignedIn || !user) return null;

  const email = user.primaryEmailAddress?.emailAddress ?? '';
  const emailHandle = email ? email.split('@')[0].split('+')[0] : '';
  const displayName = user.fullName || user.firstName || user.username || emailHandle || 'Account';

  const handleSignOut = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      removeStorage(sessionStorage, 'cacheiq:history');
      await signOut();
      setOpen(false);
    } catch {
      setError('Could not sign out. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const isSidebar = placement === 'sidebar';

  return (
    <div ref={menuRef} className={`account-bar${isSidebar ? ' is-sidebar' : ''}`}>
      <button
        type="button"
        className={isSidebar ? 'sidebar-account-btn' : 'avatar-btn'}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Account menu for ${displayName}`}
        title={displayName}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="avatar-chip">{getInitials(user)}</span>
        {isSidebar ? (
          <span className="sidebar-account-meta">
            <strong>{displayName}</strong>
            <small>{email || 'Signed in'}</small>
          </span>
        ) : null}
      </button>

      {open ? (
        <div className={`account-menu${isSidebar ? ' opens-up' : ''}`} role="menu">
          <div className="account-menu-head">
            <strong title={displayName}>{displayName}</strong>
            {email && email !== displayName ? <span title={email}>{email}</span> : null}
          </div>
          {error ? <p className="error menu-error" role="alert">{error}</p> : null}
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setOpen(false);
              openUserProfile();
            }}
          >
            Manage account
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-item is-danger"
            disabled={busy}
            onClick={handleSignOut}
          >
            {busy ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
