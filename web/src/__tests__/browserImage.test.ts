import { describe, expect, it } from 'vitest';
import { cardImage, orgsynFigureUrl } from '../browserImage';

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
    expect(cardImage({ doi: '10.1021/x', journal: 'jacs', toc_image_url: 'https://pubs.acs.org/a.gif' })).toEqual({ url: 'https://pubs.acs.org/a.gif', proxy: true, light: false });
    expect(cardImage({ doi: '10.1021/x', journal: 'jacs', toc_image_url: null })).toEqual({ url: null, proxy: false, light: false });
  });
});
