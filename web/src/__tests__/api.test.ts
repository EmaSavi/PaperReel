import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiReachable, apiUrl, createApiClient, friendlyError, imgProxyUrl, isInviteCodeComplete, isLoginCodeComplete, normalizeInviteCode, normalizeLoginCode, resetApiProbe } from '../api';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('code normalisation', () => {
  it('ignores case, spaces and dashes (login code)', () => {
    expect(normalizeLoginCode('abcd efgh-jkmn  pqrs')).toBe('ABCD-EFGH-JKMN-PQRS');
    expect(normalizeLoginCode('ABCDEFGHJKMNPQRS')).toBe('ABCD-EFGH-JKMN-PQRS');
    expect(normalizeLoginCode('  ab-cd_ef.gh jk mn pq rs ')).toBe('ABCD-EFGH-JKMN-PQRS');
  });
  it('reads Crockford look-alikes', () => {
    expect(normalizeLoginCode('oooo-iiii-llll-0000')).toBe('0000-1111-1111-0000');
  });
  it('invite codes get the PR- prefix whether typed or not', () => {
    expect(normalizeInviteCode('pr-abcd-efgh')).toBe('PR-ABCD-EFGH');
    expect(normalizeInviteCode('prabcdefgh')).toBe('PR-ABCD-EFGH');
    expect(normalizeInviteCode('abcd efgh')).toBe('PR-ABCD-EFGH');
    expect(normalizeInviteCode('PRXY 1234')).toBe('PR-PRXY-1234'); // bare body that happens to start with PR
  });
  it('completeness checks', () => {
    expect(isLoginCodeComplete('abcd-efgh-jkmn-pqrs')).toBe(true);
    expect(isLoginCodeComplete('abcd-efgh')).toBe(false);
    expect(isInviteCodeComplete('PR-ABCD-EFGH')).toBe(true);
    expect(isInviteCodeComplete('PR-ABCD')).toBe(false);
  });
});

describe('proxy URL builder', () => {
  it('builds ${API}/img?u=<encoded>', () => {
    expect(imgProxyUrl('https://pubs.acs.org/a b.jpg?x=1&y=2', '/api')).toBe('/api/img?u=https%3A%2F%2Fpubs.acs.org%2Fa%20b.jpg%3Fx%3D1%26y%3D2');
    expect(imgProxyUrl('https://x.org/i.png', 'https://api.example.com/')).toBe('https://api.example.com/img?u=https%3A%2F%2Fx.org%2Fi.png');
  });
  it('refuses non-https and empty URLs', () => {
    expect(imgProxyUrl('http://x.org/i.png', '/api')).toBeNull();
    expect(imgProxyUrl(null, '/api')).toBeNull();
    expect(imgProxyUrl('', '/api')).toBeNull();
  });
  it('joins base and path', () => {
    expect(apiUrl('/sync', '/api/')).toBe('/api/sync');
  });
});

describe('api client', () => {
  it('sends normalised codes and the bearer token', async () => {
    const f = vi.fn().mockResolvedValue(json({ token: 't', user: { id: 1, name: 'M' } }));
    const api = createApiClient('/api', f);
    await api.login('abcd efgh jkmn pqrs', 'Chrome');
    expect(f.mock.calls[0][0]).toBe('/api/auth/login');
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ login_code: 'ABCD-EFGH-JKMN-PQRS', device_name: 'Chrome' });
    f.mockResolvedValue(json({ cursor: 3, changes: [], has_more: false }));
    await api.sync('tok', 0, []);
    expect(f.mock.calls[1][1].headers.Authorization).toBe('Bearer tok');
  });
  it('maps statuses to error kinds', async () => {
    for (const [status, kind] of [[401, 'unauthorized'], [410, 'gone'], [429, 'rate_limited'], [400, 'bad_request'], [500, 'server']] as const) {
      const api = createApiClient('/api', async () => json({ detail: 'x' }, status));
      await expect(api.login('a')).rejects.toMatchObject({ kind, status });
    }
  });
  it('treats gateway errors and an empty 500 (proxy with nothing behind it) as unreachable', async () => {
    for (const status of [502, 503, 504]) await expect(createApiClient('/api', async () => new Response('', { status })).me('t')).rejects.toMatchObject({ kind: 'network' });
    await expect(createApiClient('/api', async () => new Response('', { status: 500 })).me('t')).rejects.toMatchObject({ kind: 'network' });
    await expect(createApiClient('/api', async () => new Response('Internal Server Error', { status: 500 })).me('t')).rejects.toMatchObject({ kind: 'server' });
  });
  it('maps fetch failures and HTML answers to "network"', async () => {
    await expect(createApiClient('/api', async () => Promise.reject(new TypeError('x'))).me('t')).rejects.toMatchObject({ kind: 'network' });
    await expect(createApiClient('/api', async () => new Response('<html>', { status: 200 })).me('t')).rejects.toMatchObject({ kind: 'network' });
  });
  it('204 responses resolve', async () => {
    await expect(createApiClient('/api', async () => new Response(null, { status: 204 })).logout('t')).resolves.toBeUndefined();
  });
  it('has friendly messages for each failure', () => {
    expect(friendlyError(new ApiError('network', undefined, ''))).toMatch(/offline|reach/i);
    expect(friendlyError(new ApiError('unauthorized', 401, ''), 'login')).toMatch(/login code/i);
    expect(friendlyError(new ApiError('gone', 410, ''), 'redeem')).toMatch(/used or has expired/i);
    expect(friendlyError(new ApiError('rate_limited', 429, ''))).toMatch(/too many/i);
    expect(friendlyError(new Error('boom'))).toMatch(/something went wrong/i);
  });
});

describe('api reachability', () => {
  beforeEach(() => resetApiProbe());
  it('is true only for a JSON {ok:true} health answer, and is cached', async () => {
    const f = vi.fn().mockResolvedValue(json({ ok: true, version: '1' }));
    expect(await apiReachable('/api', f)).toBe(true);
    expect(await apiReachable('/api', f)).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('is false for network errors and non-API (HTML) answers', async () => {
    expect(await apiReachable('/api', async () => Promise.reject(new Error('down')))).toBe(false);
    resetApiProbe();
    expect(await apiReachable('/api', async () => new Response('<html></html>', { status: 200 }))).toBe(false);
  });
});
