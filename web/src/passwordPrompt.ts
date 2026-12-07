/** Accounts made before passwords existed are asked, once per browser session, to set a username + password. */
import { useEffect } from 'react';
import { accountStore, useAccount } from './account';
import { ApiError, apiClient } from './api';

export const PROMPT_KEY = 'paperreels:pw-prompted';

type KV = Pick<Storage, 'getItem' | 'setItem'>;
const session = (): KV | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

/** True the first time it is asked in this session (then remembers). */
export function takePrompt(store: KV | null = session()): boolean {
  try {
    if (store?.getItem(PROMPT_KEY)) return false;
    store?.setItem(PROMPT_KEY, '1');
  } catch {
    /* storage blocked: prompt anyway */
  }
  return true;
}

/** Learns whether the signed-in account has a password (old sessions do not know yet) and opens the account sheet if not. */
export function usePasswordPrompt(open: () => void): void {
  const { account } = useAccount();
  const token = account?.token;
  const hasPassword = account?.user.has_password;
  useEffect(() => {
    if (!token || hasPassword !== undefined) return;
    let live = true;
    apiClient
      .me(token)
      .then((r) => {
        if (live && typeof r.user.has_password === 'boolean') accountStore().updateUser({ has_password: r.user.has_password, username: r.user.username ?? null, is_admin: r.user.is_admin });
      })
      .catch((e) => {
        if (e instanceof ApiError && e.kind === 'unauthorized') return; // the sync/account sheet handles revoked tokens
      });
    return () => {
      live = false;
    };
  }, [token, hasPassword]);
  useEffect(() => {
    if (token && hasPassword === false && takePrompt()) open();
  }, [token, hasPassword, open]);
}
