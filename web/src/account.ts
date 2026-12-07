/** Who is signed in on this device. Only the device token is persisted (never the login code). */
import { useSyncExternalStore } from 'react';
import type { ApiUser } from './api';

export const ACCOUNT_KEY = 'paperreels:account';
export const SYNC_KEY_PREFIX = 'paperreels:sync:';

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface Account {
  token: string;
  user: ApiUser;
  device_name: string;
}
export interface AccountState {
  account: Account | null;
  /** Shown once in the account sheet, e.g. after a revoked token. */
  notice: string | null;
}

export interface AccountStore {
  getState(): AccountState;
  subscribe(fn: () => void): () => void;
  signIn(a: Account): void;
  signOut(notice?: string | null): void;
  clearNotice(): void;
  /** Merge fresh server info (e.g. from /me) into the signed-in user; no-op when signed out. */
  updateUser(patch: Partial<ApiUser>): void;
}

function defaultStorage(): KV | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function parseAccount(txt: string | null | undefined): Account | null {
  if (!txt) return null;
  try {
    const r = JSON.parse(txt) as Partial<Account> | null;
    if (r && typeof r.token === 'string' && r.token && r.user && typeof r.user === 'object' && typeof r.user.name === 'string' && r.user.id !== undefined) {
      const u = r.user;
      const user: ApiUser = { id: u.id, name: u.name };
      if (typeof u.username === 'string' || u.username === null) user.username = u.username;
      if (typeof u.has_password === 'boolean') user.has_password = u.has_password;
      if (typeof u.is_admin === 'boolean') user.is_admin = u.is_admin;
      return { token: r.token, user, device_name: typeof r.device_name === 'string' ? r.device_name : '' };
    }
  } catch {
    /* corrupt */
  }
  return null;
}

export function createAccountStore(storage: KV | null = defaultStorage()): AccountStore {
  let state: AccountState = { account: parseAccount(storage?.getItem(ACCOUNT_KEY)), notice: null };
  const listeners = new Set<() => void>();
  const set = (next: AccountState) => {
    state = next;
    listeners.forEach((l) => l());
  };
  const persist = (a: Account | null) => {
    try {
      if (a) storage?.setItem(ACCOUNT_KEY, JSON.stringify(a));
      else storage?.removeItem(ACCOUNT_KEY);
    } catch {
      /* storage blocked: stays signed in for this session */
    }
  };
  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    signIn(a) {
      persist(a);
      set({ account: a, notice: null });
    },
    signOut(notice = null) {
      persist(null);
      set({ account: null, notice });
    },
    clearNotice() {
      if (state.notice) set({ ...state, notice: null });
    },
    updateUser(patch) {
      const a = state.account;
      if (!a) return;
      const user = { ...a.user, ...patch };
      if ((Object.keys(patch) as (keyof ApiUser)[]).every((k) => a.user[k] === user[k])) return;
      const next = { ...a, user };
      persist(next);
      set({ ...state, account: next });
    },
  };
}

let singleton: AccountStore | null = null;
export const accountStore = (): AccountStore => (singleton ??= createAccountStore());

export function useAccount(): AccountState {
  const s = accountStore();
  return useSyncExternalStore(s.subscribe, s.getState);
}

/** Short, human device label ("Chrome on Windows"). */
export function deviceLabel(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return os ? `${br} on ${os}` : br;
}
