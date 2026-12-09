/**
 * Images the reader's own browser loads when the card is on screen, built from the DOI. Never fetched by the
 * pipeline or the API image proxy, never stored: the request is the reader's own visit.
 *
 * Org. Synth.: 10.15227/orgsyn.103.0603 → https://www.orgsyn.org/content/figures/v103p0603-1.gif
 * (the scheme at the top of the procedure page).
 */
const ORGSYN_DOI = /^10\.15227\/orgsyn\.(\d{1,3})\.(\d{1,4})$/i;

export function orgsynFigureUrl(doi: string): string | null {
  const m = ORGSYN_DOI.exec(doi.trim());
  if (!m) return null;
  return `https://www.orgsyn.org/content/figures/v${m[1].padStart(3, '0')}p${m[2].padStart(4, '0')}-1.gif`;
}

/**
 * Springer Nature research articles: Figure 1 sits at a URL built from the DOI, e.g. 10.1038/s41467-026-79308-9 →
 * …/art%3A10.1038%2Fs41467-026-79308-9/MediaObjects/41467_2026_79308_Fig1_HTML.png (not online yet for very young
 * Nature papers: the card then asks the live lookup).
 */
const SPRINGER_DOI = /^10\.1038\/(s(\d{5})-0(\d{2})-(\d{4,6})-[0-9x])$/i;

export function springerFigureUrl(doi: string): string | null {
  const m = SPRINGER_DOI.exec(doi.trim());
  if (!m) return null;
  return `https://media.springernature.com/m685/springer-static/image/art%3A10.1038%2F${m[1].toLowerCase()}/MediaObjects/${m[2]}_20${m[3]}_${m[4]}_Fig1_HTML.png`;
}

/**
 * Image for a card: the pipeline's graphical abstract (proxy fallback allowed) or a browser-only one.
 * `light`: shown on a white background, like the journal page (every image: transparent schemes, Org. Synth. GIFs).
 */
export function cardImage(p: { doi: string; journal: string; toc_image_url: string | null }): { url: string | null; proxy: boolean; light: boolean; derived?: boolean } {
  if (p.toc_image_url) return { url: p.toc_image_url, proxy: true, light: true };
  if (p.journal === 'orgsyn') return { url: orgsynFigureUrl(p.doi), proxy: false, light: true };
  const sn = springerFigureUrl(p.doi);
  if (sn) return { url: sn, proxy: false, light: true, derived: true };
  return { url: null, proxy: false, light: false };
}
