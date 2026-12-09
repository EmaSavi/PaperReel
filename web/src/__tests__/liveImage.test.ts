import { beforeEach, describe, expect, it } from 'vitest';
import { _resetLiveImages, liveEligible, liveImage } from '../liveImage';

const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

describe('liveImage', () => {
  beforeEach(() => _resetLiveImages());

  it('asks the API once per DOI and keeps https answers only', async () => {
    const calls: string[] = [];
    const f = (u: string) => {
      calls.push(u);
      return ok({ url: 'https://acs.silverchair-cdn.com/x_0005.svg' });
    };
    const p = { doi: '10.1021/acs.orglett.6c04321', journal: 'orglett' };
    expect(await liveImage(p, f, 'https://api.test/api')).toBe('https://acs.silverchair-cdn.com/x_0005.svg');
    expect(await liveImage(p, f, 'https://api.test/api')).toBe('https://acs.silverchair-cdn.com/x_0005.svg');
    expect(calls).toEqual(['https://api.test/api/toc?doi=10.1021%2Facs.orglett.6c04321&journal=orglett']);
    expect(await liveImage({ doi: '10.1/js', journal: 'x' }, () => ok({ url: 'javascript:alert(1)' }), 'b')).toBeNull();
    expect(await liveImage({ doi: '10.1/err', journal: 'x' }, () => Promise.reject(new Error('net')), 'b')).toBeNull();
  });

  it('runs at most 3 lookups at a time', async () => {
    let open = 0;
    let peak = 0;
    const f = () => {
      open++;
      peak = Math.max(peak, open);
      return new Promise<Response>((r) => setTimeout(() => (open--, r(new Response('{"url":null}'))), 5));
    };
    await Promise.all(Array.from({ length: 8 }, (_, i) => liveImage({ doi: `10.1/${i}`, journal: 'jacs' }, f, 'b')));
    expect(peak).toBe(3);
  });

  it('skips papers that already have an image and journals without a live source', () => {
    expect(liveEligible({ journal: 'chemcomm', toc_image_url: null })).toBe(true);
    expect(liveEligible({ journal: 'chemcomm', toc_image_url: 'https://x/y.png' })).toBe(false);
    expect(liveEligible({ journal: 'chemrxiv', toc_image_url: null })).toBe(false);
  });
});
