import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiClient, friendlyError, type InviteInfo } from '../api';
import { copyText } from '../download';
import { useToast } from '../toast';

/** Where friends open the app: this page without the hash route. */
export const appUrl = (): string => `${window.location.origin}${window.location.pathname}`;

/** The message sent with an invite (share sheet or clipboard). */
export function inviteMessage(code: string, url: string = appUrl()): string {
  return `Join me on PaperReels, a feed of new chemistry papers.\n1. Open ${url}\n2. Filters → Account → I have an invite code\n3. Enter ${code}, then choose a username and a password.\nThe code works once.`;
}

const STATUS: Record<InviteInfo['status'], string> = { open: 'Not used yet', used: 'Used', expired: 'Expired' };
const COUNTS = [1, 2, 3, 5];

function day(iso: string | null): string {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? '' : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** Admins only: create invite codes and see who used them. */
export function InvitesPanel({ token }: { token: string }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<{ code: string; note: string | null }[]>([]);
  const [list, setList] = useState<InviteInfo[] | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    apiClient
      .listInvites(token)
      .then((l) => alive.current && setList(l))
      .catch((e) => alive.current && setError(friendlyError(e)));
  }, [token]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiClient.createInvites(token, count, note);
      if (!alive.current) return;
      const n = note.trim() || null;
      setFresh((f) => [...r.codes.map((code) => ({ code, note: n })), ...f]);
      setList(r.invites);
      setNote('');
      setCount(1);
    } catch (err) {
      if (alive.current) setError(friendlyError(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const copy = async (code: string) => toast({ text: (await copyText(inviteMessage(code))) ? 'Invite copied, ready to paste' : "Couldn't copy" });
  const share = async (code: string) => {
    const text = inviteMessage(code);
    if (navigator.share) {
      try {
        await navigator.share({ title: 'PaperReels invite', text });
        return;
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return; // user closed the share sheet
      }
    }
    await copy(code);
  };

  const canShare = typeof navigator !== 'undefined' && !!navigator.share;
  const open = list?.filter((i) => i.status === 'open').length ?? 0;

  return (
    <section className="invites" aria-label="Invites">
      <h3 className="sheet__label">Invite friends</h3>
      <form className="invites__form" onSubmit={create}>
        <input className="text-input" value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} placeholder="For whom? (optional, e.g. Marco)" aria-label="Who the invite is for" />
        <div className="invites__row">
          <label className="invites__count">
            <span>Codes</span>
            <select value={count} onChange={(e) => setCount(Number(e.target.value))} aria-label="Number of invite codes">
              {COUNTS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            {busy ? 'Creating…' : count === 1 ? 'Create invite' : `Create ${count} invites`}
          </button>
        </div>
      </form>
      {error && (
        <p className="acct-error" role="alert">
          {error}
        </p>
      )}

      {fresh.length > 0 && (
        <div className="invites__fresh">
          <p className="sheet__hint">Send these now: for privacy the codes are shown only once. Each works for one person, for 30 days.</p>
          <ul>
            {fresh.map((f) => (
              <li key={f.code}>
                <div className="invites__code">
                  <code className="acct-code__value">{f.code}</code>
                  {f.note && <span className="invites__note">{f.note}</span>}
                </div>
                <div className="invites__actions">
                  {canShare && (
                    <button type="button" className="btn btn--sm btn--primary" onClick={() => void share(f.code)}>
                      Share
                    </button>
                  )}
                  <button type="button" className="btn btn--sm" onClick={() => void copy(f.code)}>
                    Copy
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {list && list.length > 0 && (
        <>
          <h3 className="sheet__label">
            Your invites <span className="invites__summary">{open} not used yet</span>
          </h3>
          <ul className="acct-devices invites__list">
            {list.map((i) => (
              <li key={i.id}>
                <div className="acct-devices__info">
                  <span className="acct-devices__name">{i.note || 'No name'}</span>
                  <span className="acct-devices__meta">Created {day(i.created_at)}{i.status === 'open' ? ` · expires ${day(i.expires_at)}` : ''}</span>
                </div>
                <span className={`pill invites__status is-${i.status}`}>{i.status === 'used' && i.used_by ? `Joined: ${i.used_by}` : STATUS[i.status]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
