import { describe, expect, it } from 'vitest';
import { createApiClient, friendlyError, ApiError } from '../api';
import { inviteMessage } from '../components/InvitesPanel';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('invites API', () => {
  it('creates invites with a trimmed note and returns codes + list', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const api = createApiClient('/api', async (url, init) => {
      calls.push({ url: String(url), init: init! });
      return json({ codes: ['PR-AAAA-BBBB'], invites: [{ id: 1, note: 'Marco', status: 'open' }] });
    });
    const r = await api.createInvites('tok', 1, '  Marco ');
    expect(r.codes).toEqual(['PR-AAAA-BBBB']);
    expect(r.invites).toHaveLength(1);
    expect(calls[0].url).toBe('/api/me/invites');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ count: 1, note: 'Marco' });
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('omits an empty note and tolerates a malformed list', async () => {
    let body = '';
    const api = createApiClient('/api', async (_u, init) => ((body = String(init?.body)), json({ codes: null })));
    expect(await api.createInvites('t', 2, '   ')).toEqual({ codes: [], invites: [] });
    expect(JSON.parse(body)).toEqual({ count: 2 });
    expect(await createApiClient('/api', async () => json({})).listInvites('t')).toEqual([]);
  });

  it('maps 403 to a friendly "forbidden" error', async () => {
    const api = createApiClient('/api', async () => json({ detail: 'Only admins can create invites' }, 403));
    const err = await api.listInvites('t').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.kind).toBe('forbidden');
    expect(friendlyError(err)).toMatch(/can't do that/);
  });
});

describe('inviteMessage', () => {
  it('contains the link, the steps and the code', () => {
    const m = inviteMessage('PR-9W1G-XYS3', 'https://emasavi.github.io/PaperReel/');
    expect(m).toContain('https://emasavi.github.io/PaperReel/');
    expect(m).toContain('I have an invite code');
    expect(m).toContain('PR-9W1G-XYS3');
  });
});
