import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { accountStore, deviceLabel, useAccount } from '../account';
import { ApiError, PASSWORD_MIN, apiClient, apiReachable, friendlyError, isInviteCodeComplete, isLoginCodeComplete, isUsernameValid, normalizeInviteCode, normalizeLoginCode, usernameProblem, type Device, type MeResult } from '../api';
import { copyText } from '../download';
import { clearLocalData, syncController, useSyncStatus } from '../sync';
import { useToast } from '../toast';
import { userStore } from '../userdata';
import { CredentialsCard, passwordProblem } from './CredentialsCard';
import { InvitesPanel } from './InvitesPanel';
import { PasswordField, UsernameField } from './PasswordField';
import { Sheet } from './Sheet';
import { UsersPanel } from './UsersPanel';

interface Props {
  open: boolean;
  onClose: () => void;
}

/** login = username + password; code = the personal (recovery) code. */
type Mode = 'home' | 'invite' | 'login' | 'code';

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function ago(iso: string | null | undefined, now: Date = new Date()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return 'never';
  const s = Math.max(0, Math.round((now.getTime() - t) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

function CodeBox({ code, onCopy }: { code: string; onCopy: () => void }) {
  return (
    <div className="acct-code">
      <code className="acct-code__value" aria-label="Your personal login code">
        {code}
      </code>
      <button type="button" className="btn btn--sm" onClick={onCopy}>
        Copy
      </button>
    </div>
  );
}

export function AccountSheet({ open, onClose }: Props) {
  const toast = useToast();
  const { account, notice } = useAccount();
  const sync = useSyncStatus();
  const [mode, setMode] = useState<Mode>('home');
  const [invite, setInvite] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginCode, setLoginCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reachable, setReachable] = useState<boolean | null>(null);
  const [fresh, setFresh] = useState<string | null>(null); // login code to show once, right after redeeming
  const [me, setMe] = useState<MeResult | null>(null);
  const [meError, setMeError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'rotate' | 'logout' | { device: Device }>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const token = account?.token ?? null;

  const loadMe = useCallback(async () => {
    if (!token) return;
    setMeError(null);
    try {
      const r = await apiClient.me(token);
      const u = r.user;
      accountStore().updateUser({
        name: u.name,
        ...(u.username !== undefined ? { username: u.username } : {}),
        ...(typeof u.has_password === 'boolean' ? { has_password: u.has_password } : {}),
        ...(typeof u.is_admin === 'boolean' ? { is_admin: u.is_admin } : {}),
      });
      if (alive.current) setMe(r);
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof ApiError && e.kind === 'unauthorized') {
        accountStore().signOut('Your sign-in was revoked. Your papers are still here. Log in again to keep syncing.');
        return;
      }
      setMeError(friendlyError(e));
    }
  }, [token]);

  // Refresh server-side info whenever the sheet opens.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setConfirm(null);
    setReachable(null);
    void apiReachable().then((ok) => alive.current && setReachable(ok));
    if (token) void loadMe();
    else setMe(null);
  }, [open, token, loadMe]);

  useEffect(() => {
    if (!account) {
      setMe(null);
      setConfirm(null);
    } else {
      setMode('home');
    }
  }, [account]);

  const copy = async (text: string, label: string) => toast({ text: (await copyText(text)) ? `${label} copied` : "Couldn't copy" });

  const submitInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiClient.redeem(invite, '', deviceLabel(), { username, password });
      setFresh(r.login_code ?? null);
      accountStore().signIn({ token: r.token, user: { has_password: true, ...r.user }, device_name: deviceLabel() });
      setInvite('');
      setUsername('');
      setPassword('');
    } catch (err) {
      setError(friendlyError(err, 'redeem'));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const submitLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = mode === 'code' ? await apiClient.login(loginCode, deviceLabel()) : await apiClient.passwordLogin(username, password, deviceLabel());
      setFresh(null);
      accountStore().signIn({ token: r.token, user: mode === 'code' ? r.user : { has_password: true, ...r.user }, device_name: deviceLabel() });
      setLoginCode('');
      setUsername('');
      setPassword('');
    } catch (err) {
      setError(friendlyError(err, mode === 'code' ? 'login' : 'password'));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const rotate = async () => {
    if (!token) return;
    setBusy(true);
    try {
      const code = await apiClient.rotateCode(token);
      setMe((m) => (m ? { ...m, login_code: code } : m));
      setFresh(null);
      setConfirm(null);
      toast({ text: 'New login code ready. The old one no longer works.' });
    } catch (err) {
      setMeError(friendlyError(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const removeDevice = async (d: Device) => {
    if (!token) return;
    setBusy(true);
    try {
      await apiClient.removeDevice(token, d.id);
      setConfirm(null);
      await loadMe();
    } catch (err) {
      setMeError(friendlyError(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const logout = async (clear: boolean) => {
    if (!account) return;
    setBusy(true);
    const { token: tok, user } = account;
    try {
      if (!clear) await Promise.race([syncController().syncNow(), new Promise((r) => setTimeout(r, 2500))]); // best effort: push what's pending
    } catch {
      /* offline is fine */
    }
    try {
      await apiClient.logout(tok); // best effort: the token is revoked server-side when reachable
    } catch {
      /* offline: the token simply stays valid until revoked from another device */
    }
    accountStore().signOut();
    syncController().forget(user.id);
    if (clear) clearLocalData(userStore());
    setFresh(null);
    setMode('home');
    if (alive.current) setBusy(false);
    toast({ text: clear ? 'Logged out and cleared this device' : 'Logged out. Your papers stay on this device.' });
  };

  const syncLine = (() => {
    if (sync.phase === 'syncing') return 'Syncing…';
    if (sync.phase === 'offline') return `Offline. Will sync when the server is reachable${sync.lastSyncAt ? ` · last sync ${ago(sync.lastSyncAt)}` : ''}`;
    if (sync.phase === 'error') return `Last sync failed, retrying later${sync.lastSyncAt ? ` · last sync ${ago(sync.lastSyncAt)}` : ''}`;
    return sync.lastSyncAt ? `Last synced ${ago(sync.lastSyncAt)}` : 'Not synced yet';
  })();

  const code = fresh ?? me?.login_code ?? null;
  const showOffline = account ? sync.phase === 'offline' || !!meError : reachable === false;

  return (
    <Sheet open={open} onClose={onClose} label="Account" variant="bottom">
      <div className="sheet__body">
        <div className="acct-head">
          <h2 className="sheet__title sheet__title--sm">Account</h2>
          {showOffline && (
            <span className="pill pill--offline" role="status">
              Offline
            </span>
          )}
        </div>

        {!account ? (
          <>
            {notice && (
              <p className="acct-notice" role="status">
                {notice}
              </p>
            )}
            {mode === 'home' && (
              <>
                <p className="sheet__text">Sign in to keep your saved papers, feeds and seen history in sync across your devices. Everything keeps working on this device without an account.</p>
                <div className="acct-choices">
                  <button type="button" className="btn btn--primary" onClick={() => (setMode('invite'), setError(null), accountStore().clearNotice())}>
                    I have an invite code
                  </button>
                  <button type="button" className="btn" onClick={() => (setMode('login'), setError(null), accountStore().clearNotice())}>
                    Log in
                  </button>
                </div>
                {reachable === false && <p className="sheet__hint">The sync server can't be reached right now. You can still use PaperReels as usual.</p>}
              </>
            )}
            {mode === 'invite' && (
              <form onSubmit={submitInvite} className="acct-form">
                <label className="acct-field">
                  <span>Invite code</span>
                  <input
                    className="text-input acct-code-input"
                    value={invite}
                    onChange={(e) => setInvite(e.target.value.trim() ? normalizeInviteCode(e.target.value) : '')}
                    placeholder="PR-XXXX-XXXX"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    inputMode="text"
                    aria-label="Invite code"
                  />
                </label>
                <UsernameField value={username} onChange={setUsername} hint={usernameProblem(username) ?? 'Your friends see this name.'} />
                <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="new-password" hint={passwordProblem(password) ?? `At least ${PASSWORD_MIN} characters.`} />
                {error && (
                  <p className="acct-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="acct-actions">
                  <button type="submit" className="btn btn--primary" disabled={busy || !isInviteCodeComplete(invite) || !isUsernameValid(username) || password.length < PASSWORD_MIN}>
                    {busy ? 'Creating…' : 'Create account'}
                  </button>
                  <button type="button" className="btn" onClick={() => (setMode('home'), setError(null))}>
                    Back
                  </button>
                </div>
              </form>
            )}
            {mode === 'login' && (
              <form onSubmit={submitLogin} className="acct-form">
                <UsernameField value={username} onChange={setUsername} />
                <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="current-password" />
                {error && (
                  <p className="acct-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="acct-actions">
                  <button type="submit" className="btn btn--primary" disabled={busy || !username.trim() || !password}>
                    {busy ? 'Logging in…' : 'Log in'}
                  </button>
                  <button type="button" className="btn" onClick={() => (setMode('home'), setError(null))}>
                    Back
                  </button>
                </div>
                <button type="button" className="linkbtn acct-switch" onClick={() => (setMode('code'), setError(null))}>
                  No password yet, or forgot it? Use your personal code
                </button>
              </form>
            )}
            {mode === 'code' && (
              <form onSubmit={submitLogin} className="acct-form">
                <label className="acct-field">
                  <span>Personal login code</span>
                  <input
                    className="text-input acct-code-input"
                    value={loginCode}
                    onChange={(e) => setLoginCode(e.target.value.trim() ? normalizeLoginCode(e.target.value) : '')}
                    placeholder="XXXX-XXXX-XXXX-XXXX"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="Personal login code"
                  />
                </label>
                <p className="sheet__hint">The code you got when you joined (Account → Recovery code on a signed-in device). Capital letters, spaces and dashes don't matter.</p>
                {error && (
                  <p className="acct-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="acct-actions">
                  <button type="submit" className="btn btn--primary" disabled={busy || !isLoginCodeComplete(loginCode)}>
                    {busy ? 'Logging in…' : 'Log in'}
                  </button>
                  <button type="button" className="btn" onClick={() => (setMode('login'), setError(null))}>
                    Back
                  </button>
                </div>
              </form>
            )}
          </>
        ) : (
          <>
            <div className="feedstate">
              <div className="feedstate__row">
                <span className="feedstate__name">{account.user.name}</span>
                <button type="button" className="btn btn--sm" onClick={() => void syncController().syncNow()} disabled={sync.phase === 'syncing'}>
                  {sync.phase === 'syncing' ? 'Syncing…' : 'Sync now'}
                </button>
              </div>
              <p className={`acct-status${sync.phase === 'error' || sync.phase === 'offline' ? ' is-warn' : ''}`} aria-live="polite">
                {syncLine}
              </p>
            </div>

            {me && token && (
              <CredentialsCard
                key={`${account.user.id}:${me.user.has_password ? 1 : 0}`}
                token={token}
                name={me.user.name}
                username={me.user.username ?? null}
                hasPassword={me.user.has_password !== false}
                onSaved={(u) => setMe((m) => (m ? { ...m, user: { ...m.user, username: u, has_password: true } } : m))}
              />
            )}

            {code && (
              <section className={`acct-codecard${fresh ? ' is-fresh' : ''}`}>
                {fresh ? (
                  <h3 className="acct-codecard__title">Save this recovery code. With it you can log in if you forget your password.</h3>
                ) : (
                  <>
                    <h3 className="sheet__label">Recovery code</h3>
                    <p className="sheet__hint acct-codecard__text">Logs you in if you forget your password. Keep it private.</p>
                  </>
                )}
                <CodeBox code={code} onCopy={() => void copy(code, 'Code')} />
                {fresh && (
                  <button type="button" className="linkbtn" onClick={() => setFresh(null)}>
                    I've saved it
                  </button>
                )}
                {confirm === 'rotate' ? (
                  <div className="acct-confirm">
                    <span>Rotate the code? The current one stops working. Devices already signed in stay signed in.</span>
                    <div className="acct-actions">
                      <button type="button" className="btn btn--sm btn--danger" disabled={busy} onClick={() => void rotate()}>
                        Rotate code
                      </button>
                      <button type="button" className="btn btn--sm" onClick={() => setConfirm(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="linkbtn" onClick={() => setConfirm('rotate')}>
                    Rotate code
                  </button>
                )}
              </section>
            )}

            {me?.user.is_admin && token && <InvitesPanel token={token} />}
            {me?.user.is_admin && token && <UsersPanel key={`${me.user.username ?? ''}:${me.user.has_password ? 1 : 0}`} token={token} />}

            <h3 className="sheet__label">Devices</h3>
            {me ? (
              <ul className="acct-devices">
                {me.devices.map((d) => (
                  <li key={d.id}>
                    <div className="acct-devices__info">
                      <span className="acct-devices__name">
                        {d.name || 'Unnamed device'}
                        {d.current && <span className="pill">This device</span>}
                      </span>
                      <span className="acct-devices__meta">Last active {ago(d.last_seen_at ?? d.created_at)}</span>
                    </div>
                    {!d.current &&
                      (typeof confirm === 'object' && confirm?.device.id === d.id ? (
                        <span className="acct-devices__confirm">
                          <button type="button" className="btn btn--sm btn--danger" disabled={busy} onClick={() => void removeDevice(d)}>
                            Remove
                          </button>
                          <button type="button" className="btn btn--sm" onClick={() => setConfirm(null)}>
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button type="button" className="linkbtn linkbtn--danger" onClick={() => setConfirm({ device: d })}>
                          Remove
                        </button>
                      ))}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sheet__hint">{meError ?? 'Loading…'}</p>
            )}

            <div className="acct-logout">
              {confirm === 'logout' ? (
                <div className="acct-confirm">
                  <span>Log out of this device?</span>
                  <div className="acct-actions acct-actions--col">
                    <button type="button" className="btn" disabled={busy} onClick={() => void logout(false)}>
                      Log out, keep my data on this device
                    </button>
                    <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void logout(true)}>
                      Log out and clear local data
                    </button>
                    <button type="button" className="btn" onClick={() => setConfirm(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" className="btn" onClick={() => setConfirm('logout')}>
                  Log out
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
