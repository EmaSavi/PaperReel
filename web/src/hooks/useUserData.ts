import { useSyncExternalStore } from 'react';
import { userStore, type UserData } from '../userdata';

export function useUserData(): UserData {
  const s = userStore();
  return useSyncExternalStore(s.subscribe, s.getState);
}
