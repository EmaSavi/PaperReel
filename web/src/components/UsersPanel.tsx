import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient, friendlyError, type AdminUser } from '../api';
import { useToast } from '../toast';
import { ago } from './AccountSheet';

const day = (iso: string | null): string => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? '' : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

/** "last active 3 h ago" or "signed out everywhere". */
export const lastAccess = (u: Pick<AdminUser, 'last_seen_at' | 'devices'>, now?: Date): string =>
  u.devices === 0 || !u.last_seen_at ? 'Signed out everywhere' : `Last active ${ago(u.last_seen_at, now)}`;

/** Admins only: every account, its last access, and delete. */
export function UsersPanel({ token }: { token: string }) {
  const toast = useToast();
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const l = await apiClient.listUsers(token);
      if (alive.current) (setUsers(l), setError(null));
    } catch (e) {
      if (alive.current) setError(friendlyError(e));
    }
  }, [token]);
  useEffect(() => void load(), [load]);

  const remove = async (u: AdminUser) => {
    setBusy(true);
    try {
      await apiClient.deleteUser(token, u.id);
      if (!alive.current) return;
      setUsers((l) => l?.filter((x) => x.id !== u.id) ?? l);
      setConfirm(null);
      setOpen(null);
      toast({ text: `Deleted ${u.name}'s account` });
    } catch (e) {
      if (alive.current) setError(friendlyError(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <section className="users" aria-label="Accounts">
      <h3 className="sheet__label">
        Accounts {users && <span className="invites__summary">{users.length}</span>}
      </h3>
      {error && (
        <p className="acct-error" role="alert">
          {error}
        </p>
      )}
      {!users && !error && <p className="sheet__hint">Loading…</p>}
      {users && (
        <ul className="acct-devices users__list">
          {users.map((u) => {
            const expanded = open === u.id;
            return (
              <li key={u.id} className={expanded ? 'is-open' : ''}>
                <button type="button" className="users__head" aria-expanded={expanded} onClick={() => (setOpen(expanded ? null : u.id), setConfirm(null))}>
                  <span className="acct-devices__info">
                    <span className="acct-devices__name">
                      {u.name}
                      {u.me && <span className="pill">You</span>}
                      {u.is_admin && <span className="pill">Admin</span>}
                      {!u.has_password && <span className="pill pill--warn">No password</span>}
                    </span>
                    <span className="acct-devices__meta">
                      {u.username ? `@${u.username} · ` : ''}
                      {lastAccess(u)}
                    </span>
                  </span>
                  <span className="users__chev" aria-hidden="true">
                    {expanded ? '▴' : '▾'}
                  </span>
                </button>
                {expanded && (
                  <div className="users__detail">
                    <dl>
                      <dt>Joined</dt>
                      <dd>{day(u.created_at)}</dd>
                      <dt>Invited by</dt>
                      <dd>{u.invited_by ?? 'Admin code'}</dd>
                      <dt>Saved papers</dt>
                      <dd>{u.saved}</dd>
                      <dt>Devices</dt>
                      <dd>
                        {u.device_list.length === 0
                          ? 'None'
                          : u.device_list.map((d, i) => (
                              <span key={i} className="users__device">
                                {d.name} · {ago(d.last_seen_at)}
                              </span>
                            ))}
                      </dd>
                    </dl>
                    {!u.me &&
                      (confirm === u.id ? (
                        <div className="acct-confirm">
                          <span>
                            Delete {u.name}'s account? Their saved papers and sync data are removed and every device is signed out. This can't be undone.
                          </span>
                          <div className="acct-actions">
                            <button type="button" className="btn btn--sm btn--danger" disabled={busy} onClick={() => void remove(u)}>
                              {busy ? 'Deleting…' : 'Delete account'}
                            </button>
                            <button type="button" className="btn btn--sm" onClick={() => setConfirm(null)}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" className="linkbtn linkbtn--danger" onClick={() => setConfirm(u.id)}>
                          Delete account
                        </button>
                      ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
