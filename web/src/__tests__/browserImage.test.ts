import { describe, expect, it } from 'vitest';
import { cardImage, orgsynFigureUrl, springerFigureUrl } from '../browserImage';

describe('browser-only images', () => {
  it('builds the Org. Synth. scheme URL from the DOI', () => {
    expect(orgsynFigureUrl('10.15227/orgsyn.103.0603')).toBe('https://www.orgsyn.org/content/figures/v103p0603-1.gif');
    expect(orgsynFigureUrl('10.15227/ORGSYN.101.0229')).toBe('https://www.orgsyn.org/content/figures/v101p0229-1.gif');
    expect(orgsynFigureUrl('10.15227/orgsyn.96.42')).toBe('https://www.orgsyn.org/content/figures/v096p0042-1.gif');
    expect(orgsynFigureUrl('10.1021/jacs.5b00001')).toBeNull();
  });
  it('uses it only for Org. Synth. cards without a graphical abstract, never via the proxy', () => {
    expect(cardImage({ doi: '10.15227/orgsyn.103.0603', journal: 'orgsyn', toc_image_url: null })).toEqual({
      url: 'https://www.orgsyn.org/content/figures/v103p0603-1.gif',
      proxy: false,
      light: true,
    });
    expect(cardImage({ doi: '10.1021/x', journal: 'jacs', toc_image_url: 'https://pubs.acs.org/a.gif' })).toEqual({ url: 'https://pubs.acs.org/a.gif', proxy: true, light: true });
    expect(cardImage({ doi: '10.1021/x', journal: 'jacs', toc_image_url: null })).toEqual({ url: null, proxy: false, light: false });
  });
});

describe('"only with graphical abstract" counts browser-only images', () => {
  it('keeps Org. Synth. cards', async () => {
    const { filterPapers } = await import('../filters');
    const base = { title: 't', date: '2026-12-08', online_at: '2026-12-08T00:00:00Z', authors: [], abstract: null, keywords: [], topics: [], image_source: null, url: '', type: 'article', sources: [], first_seen_at: '' };
    const papers = [
      { ...base, doi: '10.15227/orgsyn.103.0603', journal: 'orgsyn', toc_image_url: null },
      { ...base, doi: '10.1039/d6cc06776j', journal: 'chemcomm', toc_image_url: null },
    ] as never[];
    const f = { journals: ['orgsyn', 'chemcomm'], range: 'custom', from: '2026-12-01', to: '2026-12-09', include: [], exclude: [], authors: [], onlyImages: true, sort: 'newest' } as never;
    expect(filterPapers(papers, f, new Date('2026-12-09T12:00:00Z')).map((p: { journal: string }) => p.journal)).toEqual(['orgsyn']);
  });
});


describe('springerFigureUrl', () => {
  it('builds Figure 1 from a Springer Nature DOI', () => {
    expect(springerFigureUrl('10.1038/s41467-026-79308-9')).toBe(
      'https://media.springernature.com/m685/springer-static/image/art%3A10.1038%2Fs41467-026-79308-9/MediaObjects/41467_2026_79308_Fig1_HTML.png',
    );
    expect(springerFigureUrl('10.1038/d41586-026-00001-1')).toBeNull();
    expect(springerFigureUrl('10.1021/jacs.6c01234')).toBeNull();
  });
  it('is the card image for Springer papers without one', () => {
    expect(cardImage({ doi: '10.1038/s41557-026-01234-5', journal: 'natchem', toc_image_url: null })).toMatchObject({ derived: true, proxy: false });
  });
});
