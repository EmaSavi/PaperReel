import { useState, type FormEvent } from 'react';
import { accountStore } from '../account';
import { PASSWORD_MIN, apiClient, friendlyError, isUsernameValid, usernameProblem } from '../api';
import { useToast } from '../toast';
import { PasswordField, UsernameField } from './PasswordField';

/** A username to suggest from the display name ("Ema Savi" → "ema.savi"), or '' when none fits the rules. */
export function suggestUsername(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '.')
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^[._-]+/, '')
    .slice(0, 30);
  return isUsernameValid(s) ? s : '';
}

export const passwordProblem = (pw: string): string | null => (pw && pw.length < PASSWORD_MIN ? `At least ${PASSWORD_MIN} characters.` : null);

interface Props {
  token: string;
  name: string;
  username: string | null;
  hasPassword: boolean;
  onSaved: (username: string) => void;
}

/**
 * Accounts without a password get a prominent "set a username and password" card;
 * the others see their username and can change it (current password required).
 */
export function CredentialsCard({ token, name, username, hasPassword, onSaved }: Props) {
  const toast = useToast();
  const [editing, setEditing] = useState(!hasPassword);
  const [user, setUser] = useState(username ?? suggestUsername(name));
  const [pw, setPw] = useState('');
  const [current, setCurrent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid = isUsernameValid(user) && pw.length >= PASSWORD_MIN && (!hasPassword || current.length > 0);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiClient.setCredentials(token, user, pw, hasPassword ? current : undefined);
      accountStore().updateUser({ username: r.username, has_password: true });
      onSaved(r.username);
      setPw('');
      setCurrent('');
      setEditing(false);
      toast({ text: hasPassword ? 'Login details updated' : 'Password set. Use it to log in on your other devices.' });
    } catch (err) {
      setError(friendlyError(err, 'credentials'));
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <section className="acct-login">
        <h3 className="sheet__label">Login</h3>
        <div className="acct-login__row">
          <span>
            Username <b>{username}</b>
          </span>
          <button type="button" className="linkbtn" onClick={() => (setEditing(true), setUser(username ?? ''), setError(null))}>
            Change
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className={`acct-codecard${hasPassword ? '' : ' is-fresh'}`} aria-label="Username and password">
      {hasPassword ? (
        <h3 className="sheet__label">Change username or password</h3>
      ) : (
        <>
          <h3 className="acct-codecard__title">Set a username and password</h3>
          <p className="sheet__hint acct-codecard__text">From now on you log in with these. Your personal code stays as a recovery code.</p>
        </>
      )}
      <form className="acct-form" onSubmit={save}>
        <UsernameField value={user} onChange={setUser} hint={usernameProblem(user)} autoComplete="username" />
        {hasPassword && <PasswordField label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" />}
        <PasswordField label={hasPassword ? 'New password' : 'Password'} value={pw} onChange={setPw} autoComplete="new-password" hint={passwordProblem(pw) ?? `At least ${PASSWORD_MIN} characters.`} />
        {error && (
          <p className="acct-error" role="alert">
            {error}
          </p>
        )}
        <div className="acct-actions">
          <button type="submit" className="btn btn--primary" disabled={busy || !valid}>
            {busy ? 'Saving…' : hasPassword ? 'Save' : 'Set password'}
          </button>
          {hasPassword && (
            <button type="button" className="btn" onClick={() => (setEditing(false), setPw(''), setCurrent(''), setError(null))}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
