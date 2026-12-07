import { describe, expect, it, vi } from 'vitest';
import { createAccountStore, parseAccount } from '../account';
import { ApiError, createApiClient, friendlyError, isUsernameValid, usernameProblem } from '../api';
import { passwordProblem, suggestUsername } from '../components/CredentialsCard';
import { lastAccess } from '../components/UsersPanel';
import { PROMPT_KEY, takePrompt } from '../passwordPrompt';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
type Init = { body: string; method: string; headers: Record<string, string> };
/** The n-th fetch call of a mock: [url, init]. */
const req = (f: { mock: { calls: unknown[][] } }, n: number) => f.mock.calls[n] as [string, Init];
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('usernames and passwords', () => {
  it('follows the server rule (lower-cased, trimmed)', () => {
    expect(isUsernameValid('  Ema.Savi ')).toBe(true);
    expect(isUsernameValid('ab')).toBe(false);
    expect(isUsernameValid('has space')).toBe(false);
    expect(isUsernameValid('.dot')).toBe(false);
    expect(usernameProblem('')).toBeNull();
    expect(usernameProblem('ab')).toMatch(/3 characters/);
    expect(usernameProblem('a b c')).toMatch(/letters, digits/);
    expect(passwordProblem('')).toBeNull();
    expect(passwordProblem('short')).toMatch(/8 characters/);
    expect(passwordProblem('long enough')).toBeNull();
  });
  it('suggests a username from the display name', () => {
    expect(suggestUsername('Ema Savi')).toBe('ema.savi');
    expect(suggestUsername('Niccolò  Rossi')).toBe('niccolo.rossi');
    expect(suggestUsername('Jo')).toBe('');
    expect(suggestUsername('李')).toBe('');
  });
});

describe('API client: passwords and accounts', () => {
  it('signs up with username + password and leaves the name out', async () => {
    const f = vi.fn(async () => json({ token: 't', login_code: 'X', user: { id: 1, name: 'ema', username: 'ema' } }));
    const api = createApiClient('/api', f);
    await api.redeem('pr abcd efgh', '', 'Phone', { username: ' Ema ', password: 'secret12' });
    expect(req(f, 0)[0]).toBe('/api/auth/redeem');
    expect(JSON.parse(req(f, 0)[1].body)).toEqual({ invite_code: 'PR-ABCD-EFGH', username: 'ema', password: 'secret12', device_name: 'Phone' });
  });
  it('logs in with a password and sets credentials', async () => {
    const f = vi.fn(async () => json({ token: 't', user: { id: 1, name: 'ema' }, username: 'ema', has_password: true }));
    const api = createApiClient('/api', f);
    await api.passwordLogin('EMA', 'pw', 'Phone');
    expect(req(f, 0)[0]).toBe('/api/auth/password');
    expect(JSON.parse(req(f, 0)[1].body)).toEqual({ username: 'ema', password: 'pw', device_name: 'Phone' });
    await api.setCredentials('tok', 'Ema', 'newpassword', 'old');
    expect(req(f, 1)[0]).toBe('/api/me/credentials');
    expect(req(f, 1)[1].headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(req(f, 1)[1].body)).toEqual({ username: 'ema', password: 'newpassword', current_password: 'old' });
    await api.setCredentials('tok', 'ema', 'newpassword');
    expect(JSON.parse(req(f, 2)[1].body)).toEqual({ username: 'ema', password: 'newpassword' });
  });
  it('lists and deletes accounts', async () => {
    const f = vi.fn(async (url: string, _init?: unknown) => (url.endsWith('users') ? json({ users: [{ id: 2, name: 'Marco' }] }) : new Response(null, { status: 204 })));
    const api = createApiClient('/api', f);
    expect((await api.listUsers('tok'))[0].name).toBe('Marco');
    await api.deleteUser('tok', 2);
    expect(req(f, 1)[0]).toBe('/api/me/admin/users/2');
    expect(req(f, 1)[1].method).toBe('DELETE');
  });
  it('maps the new errors to plain language', async () => {
    const api = createApiClient('/api', async () => json({ detail: 'That username is taken' }, 409));
    await expect(api.passwordLogin('a', 'b')).rejects.toMatchObject({ kind: 'conflict' });
    expect(friendlyError(new ApiError('conflict', 409, ''))).toMatch(/taken/);
    expect(friendlyError(new ApiError('unauthorized', 401, ''), 'password')).toMatch(/username or password/i);
    expect(friendlyError(new ApiError('forbidden', 403, ''), 'credentials')).toMatch(/current password/i);
    expect(friendlyError(new ApiError('bad_request', 400, 'Password: 8-128 characters'))).toBe('Password: 8-128 characters.');
  });
});

describe('account store keeps password info', () => {
  it('parses and updates has_password / username', () => {
    const raw = JSON.stringify({ token: 't', user: { id: 1, name: 'A', has_password: false, username: null, extra: 1 }, device_name: 'd' });
    expect(parseAccount(raw)?.user).toEqual({ id: 1, name: 'A', has_password: false, username: null });
    expect(parseAccount(JSON.stringify({ token: 't', user: { id: 1, name: 'A' } }))?.user).toEqual({ id: 1, name: 'A' });

    const kv = memory();
    const s = createAccountStore(kv);
    s.signIn({ token: 't', user: { id: 1, name: 'A' }, device_name: 'd' });
    const seen = vi.fn();
    s.subscribe(seen);
    s.updateUser({ has_password: true, username: 'a' });
    expect(s.getState().account?.user).toMatchObject({ has_password: true, username: 'a' });
    expect(JSON.parse(kv.getItem('paperreels:account')!).user.has_password).toBe(true);
    s.updateUser({ has_password: true }); // no change: no notification
    expect(seen).toHaveBeenCalledTimes(1);
    s.signOut();
    s.updateUser({ name: 'B' });
    expect(s.getState().account).toBeNull();
  });
  it('prompts for a password once per session', () => {
    const kv = memory();
    expect(takePrompt(kv)).toBe(true);
    expect(kv.getItem(PROMPT_KEY)).toBe('1');
    expect(takePrompt(kv)).toBe(false);
  });
});

describe('admin accounts list', () => {
  it('describes last access', () => {
    const now = new Date('2026-12-07T12:00:00Z');
    expect(lastAccess({ devices: 1, last_seen_at: '2026-12-07T09:00:00Z' }, now)).toBe('Last active 3 h ago');
    expect(lastAccess({ devices: 0, last_seen_at: null }, now)).toBe('Signed out everywhere');
  });
});
