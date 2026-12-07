/**
 * API client (docs/api.md). Base URL: `VITE_API_URL` or same-origin `/api`.
 * Nothing here throws at the user: callers get an `ApiError` with a `kind` and map it to a friendly message.
 */
import type { FetchLike } from './data';

const rawBase: string = (import.meta.env?.VITE_API_URL as string | undefined) || '/api';
export const API_BASE: string = rawBase.replace(/\/+$/, '');

export const apiUrl = (path: string, base: string = API_BASE): string => `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;

/** `${API}/img?u=<encoded>`; null for anything that is not an https URL (the proxy only serves https). */
export function imgProxyUrl(url: string | null | undefined, base: string = API_BASE): string | null {
  if (!url || !/^https:\/\//i.test(url)) return null;
  return `${apiUrl('img', base)}?u=${encodeURIComponent(url)}`;
}

// ---- code normalisation ----------------------------------------------------

/** Crockford base32 reading rules: O→0, I/L→1 (valid codes never contain those letters). */
const crockford = (s: string): string => s.replace(/O/g, '0').replace(/[IL]/g, '1');
const group = (s: string, n: number): string => (s.match(new RegExp(`.{1,${n}}`, 'g')) ?? []).join('-');

/** Case-insensitive, spaces/dashes/anything non-alphanumeric ignored → `XXXX-XXXX-XXXX-XXXX`. */
export function normalizeLoginCode(input: string): string {
  return group(crockford(input.toUpperCase().replace(/[^A-Z0-9]/g, '')), 4);
}

/** → `PR-XXXX-XXXX` (the `PR` prefix is optional when typing). */
export function normalizeInviteCode(input: string): string {
  let s = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.startsWith('PR') && s.length > 8) s = s.slice(2); // a bare 8-char body may itself start with "PR"
  return `PR-${group(crockford(s), 4)}`;
}

export const isLoginCodeComplete = (input: string): boolean => normalizeLoginCode(input).replace(/-/g, '').length === 16;
export const isInviteCodeComplete = (input: string): boolean => normalizeInviteCode(input).replace(/-/g, '').length === 10;

// ---- errors ----------------------------------------------------------------

export type ApiErrorKind = 'network' | 'unauthorized' | 'forbidden' | 'bad_request' | 'not_found' | 'conflict' | 'gone' | 'rate_limited' | 'server';

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    readonly status: number | undefined,
    readonly detail: string,
  ) {
    super(`${kind}${status ? ` (${status})` : ''}: ${detail}`);
    this.name = 'ApiError';
  }
}

const kindOf = (status: number): ApiErrorKind =>
  status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : status === 400 || status === 422 ? 'bad_request' : status === 404 ? 'not_found' : status === 409 ? 'conflict' : status === 410 ? 'gone' : status === 429 ? 'rate_limited' : 'server';

export type ErrorContext = 'redeem' | 'login' | 'password' | 'credentials' | 'generic';

export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
export const PASSWORD_MIN = 8;
/** Same rule as the server: trimmed, lower case, 3-30 of a-z 0-9 . _ - (not starting with a symbol). */
export const normalizeUsername = (s: string): string => s.trim().toLowerCase();
export const isUsernameValid = (s: string): boolean => USERNAME_RE.test(normalizeUsername(s));
/** Hint under the username field, or null when it is fine (or still empty). */
export function usernameProblem(s: string): string | null {
  const u = normalizeUsername(s);
  if (!u || USERNAME_RE.test(u)) return null;
  if (u.length < 3) return 'At least 3 characters.';
  if (u.length > 30) return 'At most 30 characters.';
  return 'Use only letters, digits, dots, dashes or underscores, starting with a letter or digit.';
}

/** Plain-language message for the account sheet. */
export function friendlyError(e: unknown, ctx: ErrorContext = 'generic'): string {
  if (!(e instanceof ApiError)) return 'Something went wrong. Please try again.';
  switch (e.kind) {
    case 'network':
      return "Can't reach the server right now. You're offline, or the server is down. Your papers still work.";
    case 'conflict':
      return 'That username is taken. Try another one.';
    case 'unauthorized':
      if (ctx === 'password') return "Username or password doesn't match. Check them and try again.";
      return ctx === 'login' ? "That login code doesn't match. Check it and try again." : ctx === 'redeem' ? "That invite code isn't valid." : 'Your session has ended. Please log in again.';
    case 'forbidden':
      return ctx === 'credentials' ? 'Your current password is wrong.' : "Your account can't do that.";
    case 'gone':
      return 'That invite code was already used or has expired. Ask for a new one.';
    case 'rate_limited':
      return 'Too many attempts. Wait a minute and try again.';
    case 'bad_request':
      if (/^(Username|Password):/.test(e.detail)) return `${e.detail}.`;
      return ctx === 'redeem' ? 'Check the invite code and the name, then try again.' : 'Please check what you entered and try again.';
    case 'not_found':
      return 'The server could not find that.';
    default:
      return 'The server had a problem. Try again in a moment.';
  }
}

// ---- types -----------------------------------------------------------------

export interface ApiUser {
  id: string | number;
  name: string;
  /** Can create invite codes from the app. */
  is_admin?: boolean;
  username?: string | null;
  /** False for accounts made before passwords: the app asks them to set one. */
  has_password?: boolean;
}
export interface AuthResult {
  token: string;
  user: ApiUser;
  login_code?: string;
}
export interface Device {
  id: string | number;
  name: string;
  created_at: string;
  last_seen_at: string | null;
  current: boolean;
}
export interface MeResult {
  user: ApiUser & { created_at?: string };
  login_code: string | null;
  devices: Device[];
}
export type InviteStatus = 'open' | 'used' | 'expired';
export interface InviteInfo {
  id: number;
  note: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  /** Name of the friend who redeemed it. */
  used_by: string | null;
  status: InviteStatus;
}
/** An account as an admin sees it. */
export interface AdminUser {
  id: number;
  name: string;
  username: string | null;
  is_admin: boolean;
  has_password: boolean;
  created_at: string | null;
  /** Latest activity on any of its devices; null when signed out everywhere. */
  last_seen_at: string | null;
  devices: number;
  device_list: { name: string; last_seen_at: string | null }[];
  saved: number;
  /** Who invited them from the app; null when the invite came from the admin token. */
  invited_by: string | null;
  /** The admin looking at the list. */
  me: boolean;
}
export interface ApiRecord {
  kind: string;
  key: string;
  data: Record<string, unknown>;
  updated_at: string;
  deleted: boolean;
}
export interface SyncResponse {
  cursor: number;
  changes: ApiRecord[];
  has_more: boolean;
  server_time?: string;
}

export interface ApiClient {
  /** New account. `creds` sets the username + password (the name defaults to the username). */
  redeem(inviteCode: string, name: string, deviceName?: string, creds?: { username: string; password: string }): Promise<AuthResult>;
  /** Log in with the personal (recovery) code. */
  login(loginCode: string, deviceName?: string): Promise<AuthResult>;
  passwordLogin(username: string, password: string, deviceName?: string): Promise<AuthResult>;
  /** Set (or change: then `current` is required) the username and password. */
  setCredentials(token: string, username: string, password: string, current?: string): Promise<{ username: string; has_password: boolean }>;
  logout(token: string): Promise<void>;
  me(token: string): Promise<MeResult>;
  rotateCode(token: string): Promise<string>;
  removeDevice(token: string, id: string | number): Promise<void>;
  sync(token: string, cursor: number, changes: ApiRecord[]): Promise<SyncResponse>;
  /** Admins only: new invite codes (shown once) plus the updated list of invites they created. */
  createInvites(token: string, count: number, note?: string): Promise<{ codes: string[]; invites: InviteInfo[] }>;
  listInvites(token: string): Promise<InviteInfo[]>;
  /** Admins only. */
  listUsers(token: string): Promise<AdminUser[]>;
  deleteUser(token: string, id: number): Promise<void>;
}

export function createApiClient(base: string = API_BASE, fetchFn: FetchLike = (i, init) => fetch(i, init)): ApiClient {
  async function call<T>(method: string, path: string, opts: { token?: string; body?: unknown; empty?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await fetchFn(apiUrl(path, base), { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), cache: 'no-store' });
    } catch {
      throw new ApiError('network', undefined, 'network error');
    }
    if (!res.ok) {
      let detail = res.statusText;
      let text = '';
      try {
        text = await res.text();
        const j = JSON.parse(text) as { detail?: unknown };
        if (typeof j?.detail === 'string') detail = j.detail;
      } catch {
        /* not JSON */
      }
      // A proxy with nothing behind it (dev/preview server, gateway) answers 502/503/504 or an empty 500: that is "unreachable".
      if (res.status === 502 || res.status === 503 || res.status === 504 || (res.status === 500 && !text.trim())) throw new ApiError('network', res.status, 'API unreachable');
      throw new ApiError(kindOf(res.status), res.status, detail);
    }
    if (opts.empty || res.status === 204) return undefined as T;
    try {
      return (await res.json()) as T;
    } catch {
      // e.g. a dev server answering with index.html: not our API
      throw new ApiError('network', res.status, 'invalid response');
    }
  }
  const deviceName = (n?: string) => (n ? { device_name: n } : {});
  return {
    redeem: (invite_code, name, dn, creds) =>
      call('POST', 'auth/redeem', {
        body: {
          invite_code: normalizeInviteCode(invite_code),
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(creds ? { username: normalizeUsername(creds.username), password: creds.password } : {}),
          ...deviceName(dn),
        },
      }),
    login: (login_code, dn) => call('POST', 'auth/login', { body: { login_code: normalizeLoginCode(login_code), ...deviceName(dn) } }),
    passwordLogin: (username, password, dn) => call('POST', 'auth/password', { body: { username: normalizeUsername(username), password, ...deviceName(dn) } }),
    setCredentials: (token, username, password, current) =>
      call('POST', 'me/credentials', { token, body: { username: normalizeUsername(username), password, ...(current ? { current_password: current } : {}) } }),
    logout: (token) => call('POST', 'auth/logout', { token, empty: true }),
    me: (token) => call('GET', 'me', { token }),
    async rotateCode(token) {
      const r = await call<{ login_code: string }>('POST', 'me/login-code/rotate', { token });
      return r.login_code;
    },
    removeDevice: (token, id) => call('DELETE', `me/devices/${encodeURIComponent(String(id))}`, { token, empty: true }),
    async createInvites(token, count, note) {
      const r = await call<{ codes?: string[]; invites?: InviteInfo[] }>('POST', 'me/invites', { token, body: { count, note: note?.trim() || undefined } });
      return { codes: Array.isArray(r?.codes) ? r.codes : [], invites: Array.isArray(r?.invites) ? r.invites : [] };
    },
    async listInvites(token) {
      const r = await call<{ invites?: InviteInfo[] }>('GET', 'me/invites', { token });
      return Array.isArray(r?.invites) ? r.invites : [];
    },
    async listUsers(token) {
      const r = await call<{ users?: AdminUser[] }>('GET', 'me/admin/users', { token });
      return Array.isArray(r?.users) ? r.users : [];
    },
    deleteUser: (token, id) => call('DELETE', `me/admin/users/${encodeURIComponent(String(id))}`, { token, empty: true }),
    async sync(token, cursor, changes) {
      const r = await call<Partial<SyncResponse>>('POST', 'sync', { token, body: { cursor, changes } });
      if (!r || typeof r.cursor !== 'number' || !Array.isArray(r.changes)) throw new ApiError('server', 200, 'malformed sync response');
      return { cursor: r.cursor, changes: r.changes, has_more: r.has_more === true, server_time: r.server_time };
    },
  };
}

export const apiClient: ApiClient = createApiClient();

// ---- reachability (cheap, cached) -------------------------------------------

let probe: { at: number; ok: boolean; p: Promise<boolean> } | null = null;

/** Is the API answering? Cached 60 s when up, 20 s when down. Used before the image-proxy retry. */
export function apiReachable(base: string = API_BASE, fetchFn: FetchLike = (i, init) => fetch(i, init), now: () => number = Date.now): Promise<boolean> {
  if (probe && now() - probe.at < (probe.ok ? 60_000 : 20_000)) return probe.p;
  const at = now();
  const p = (async () => {
    try {
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), 4000) : 0;
      const res = await fetchFn(apiUrl('health', base), { cache: 'no-store', signal: ctl?.signal });
      if (timer) clearTimeout(timer);
      if (!res.ok) return false;
      const j = (await res.json()) as { ok?: unknown };
      return j?.ok === true;
    } catch {
      return false;
    }
  })();
  const entry = { at, ok: false, p };
  probe = entry;
  void p.then((ok) => {
    entry.ok = ok;
  });
  return p;
}

/** Test hook. */
export function resetApiProbe(): void {
  probe = null;
}
