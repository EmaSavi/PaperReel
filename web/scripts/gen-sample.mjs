// Generates realistic sample data (relative to today, UTC) into web/sample-data/.
// Usage: node scripts/gen-sample.mjs   (run automatically by `npm run dev:sample`)
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'sample-data');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'papers'), { recursive: true });
mkdirSync(join(out, 'img'), { recursive: true });

const journals = [
  ['jacs', 'Journal of the American Chemical Society', 'J. Am. Chem. Soc.', 'acs', '#E8A33D'],
  ['angew', 'Angewandte Chemie International Edition', 'Angew. Chem. Int. Ed.', 'wiley', '#4F8FE6'],
  ['orglett', 'Organic Letters', 'Org. Lett.', 'acs', '#E0604C'],
  ['joc', 'The Journal of Organic Chemistry', 'J. Org. Chem.', 'acs', '#3FB68B'],
  ['chemsci', 'Chemical Science', 'Chem. Sci.', 'rsc', '#B65FD6'],
  ['natchem', 'Nature Chemistry', 'Nat. Chem.', 'nature', '#D9435F'],
].map(([id, name, abbrev, publisher, accent]) => ({ id, name, abbrev, publisher, accent, default: true }));

const names = ['Jane Q. Smith', 'Li Wei', 'Maria Garcia-Lopez', 'Jean-Pierre Dupont', 'Ludwig van Beethoven', 'Aiko Tanaka', 'Rahul Sharma', 'Elena Petrova', 'Tobias Müller', 'Sofia Rossi', 'Wei Zhang', 'Hannah Kim', 'Omar Haddad', 'Chloe Martin', 'Pedro Alvarez', 'Yuki Sato', 'Priya Nair', 'Lars Andersson', 'Fatima Zahra', 'David Cohen', 'Xin Liu', 'Anna Kowalski', 'John A. Smith Jr.', 'Min-Jun Park', 'Giulia Bianchi', 'Noah Williams', 'Sara Ahmed', 'Karl Friedrich Gauss'];
const authorsFor = (seed, n) => Array.from({ length: n }, (_, i) => names[(seed * 7 + i * 5) % names.length]);

const ABS = [
  'Catalytic enantioselective construction of quaternary stereocenters remains a central challenge in synthesis. Here we report a general strategy that combines a chiral phosphoric acid with a photoredox cycle to deliver the products in high yield and excellent enantioselectivity.\n\nMechanistic studies, including kinetic isotope effects and DFT calculations, support a radical-polar crossover pathway. The method was applied to the concise synthesis of three bioactive natural products.',
  'Metal-organic frameworks (MOFs) offer tunable porosity for gas separation, yet their stability under humid conditions limits deployment. We describe a family of zirconium MOFs bearing hydrophobic linkers that retain crystallinity after 500 adsorption-desorption cycles and show CO2/N2 selectivity above 150.',
  'The development of earth-abundant catalysts for water oxidation is essential for sustainable fuel production. A cobalt-based molecular catalyst is reported that operates at an overpotential of 280 mV with a turnover frequency exceeding 1,000 s-1 in neutral aqueous solution.',
  'We report the first isolable example of a room-temperature stable singlet carbene featuring a mesoionic backbone. Single-crystal X-ray diffraction, NMR spectroscopy and computational analysis reveal strong sigma-donation and weak pi-acceptance.',
  'Late-stage C-H functionalization enables rapid diversification of complex molecules. Using a bifunctional ligand, we achieve site-selective meta-C-H arylation of a broad range of arenes, including drug-like scaffolds, under mild conditions.',
];

// [journal, title, keywords, topics, abstractIdx|null, nAuthors, toc kind]
const P = [
  ['jacs', 'Photoredox/Chiral Phosphoric Acid Dual Catalysis for the Enantioselective Construction of All-Carbon Quaternary Stereocenters', ['photoredox', 'asymmetric catalysis', 'radicals'], ['Asymmetric Synthesis and Catalysis', 'Photochemistry'], 0, 6, 'wide'],
  ['angew', 'Hydrophobic Zirconium MOFs for Humid CO2 Capture', ['mof', 'co2 capture'], ['Metal-Organic Frameworks'], 1, 4, 'square'],
  ['chemsci', 'A Cobalt Molecular Catalyst for Neutral-pH Water Oxidation', ['water oxidation', 'cobalt'], ['Electrocatalysis'], 2, 5, 'wide'],
  ['jacs', 'Isolable Mesoionic Singlet Carbene', ['carbene'], [], 3, 3, 'tall'],
  ['jacs', 'Meta-C–H Arylation', ['c-h activation'], ['Organometallic Chemistry'], null, 2, 'wide'],
  ['angew', 'Total Synthesis of (−)-Daphnane Diterpenoids Enabled by a Bioinspired Cascade Cyclization and Late-Stage Oxidation Strategy Featuring Unprecedented Skeletal Rearrangement', ['total synthesis', 'natural products', 'cascade', 'diterpenoids', 'oxidation'], ['Synthetic Organic Chemistry'], 4, 28, 'wide'],
  ['chemsci', 'Machine-Learning-Guided Discovery of Low-Cost Organic Redox Flow Battery Electrolytes', ['machine learning', 'flow batteries'], ['Electrochemical Energy Storage'], 1, 9, 'wide'],
  ['jacs', 'Programmable DNA Origami Nanoreactors', ['dna nanotechnology', 'nanoreactors', 'enzymes'], ['DNA and Nucleic Acid Chemistry'], 2, 7, 'square'],
  ['angew', 'Strain-Promoted Click Chemistry in Living Cells', ['bioorthogonal', 'click chemistry'], ['Chemical Biology'], null, 8, 'broken'],
  ['chemsci', 'Excited-State Dynamics of Thermally Activated Delayed Fluorescence Emitters', ['tadf', 'oleds'], ['Photophysics'], 3, 5, 'none'],
  ['jacs', 'Nickel-Catalyzed Reductive Cross-Electrophile Coupling of Alkyl Halides', ['nickel', 'cross-coupling', 'reductive coupling'], ['Organometallic Chemistry', 'Catalysis'], 4, 5, 'wide'],
  ['angew', 'Single-Atom Iron Sites for Selective Methane Oxidation', ['single-atom catalysts', 'methane'], ['Heterogeneous Catalysis'], 0, 6, 'square'],
  ['jacs', 'Biocatalytic Nitrene Transfer', ['biocatalysis', 'nitrene', 'directed evolution'], ['Enzyme Catalysis'], 1, 4, 'wide'],
  ['chemsci', 'Mechanochemical Synthesis of Perovskite Nanocrystals', ['mechanochemistry', 'perovskites'], ['Perovskite Materials'], null, 3, 'tall'],
  ['jacs', 'Selective Electrochemical Reduction of CO2 to Ethylene on Copper Grain Boundaries', ['electrocatalysis', 'co2 reduction', 'copper'], [], 2, 10, 'wide'],
  ['angew', 'Frustrated Lewis Pair Activation of Dinitrogen', ['flp', 'n2 activation'], ['Main Group Chemistry'], 3, 5, 'none'],
  ['chemsci', 'Supramolecular Polymerization Pathway Control by Kinetic Trapping', ['supramolecular', 'self-assembly'], ['Supramolecular Chemistry'], 4, 6, 'wide'],
  ['jacs', 'Radical Cation Diels–Alder Reactions Driven by Visible Light', ['photocatalysis', 'cycloaddition'], ['Photochemistry'], 0, 5, 'square'],
  ['angew', 'Covalent Organic Frameworks as Proton Conductors', ['cofs', 'proton conduction'], ['Porous Materials'], 1, 7, 'wide'],
  ['jacs', 'Cryo-EM Structure of a Nonribosomal Peptide Synthetase Module', ['cryo-em', 'nrps'], ['Structural Biology'], 2, 12, 'tall'],
  ['chemsci', 'Atroposelective Synthesis of Axially Chiral Biaryls via Organocatalysis', ['atropisomers', 'organocatalysis'], ['Asymmetric Synthesis and Catalysis'], 3, 4, 'wide'],
  ['jacs', 'Lithium-Ion Transport in Sulfide Solid Electrolytes', ['solid electrolytes', 'batteries'], ['Solid-State Ionics'], 4, 8, 'wide'],
  ['angew', 'Ring Expansion of Azetidines', ['ring expansion', 'azetidine'], [], null, 3, 'none'],
  ['chemsci', 'Quantum Dot Photocatalysts for Hydrogen Evolution', ['quantum dots', 'hydrogen evolution', 'photocatalysis'], ['Photocatalysis'], 1, 6, 'square'],
  ['jacs', 'Phosphine-Catalyzed Annulations of Allenoates: Mechanism, Scope, and Synthetic Applications', ['phosphine catalysis', 'annulation'], ['Organocatalysis'], 2, 5, 'wide'],
];

function rng(seed) {
  let s = seed * 2654435761 >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function tocSvg(i, accent, kind) {
  const [w, h] = kind === 'wide' ? [1600, 700] : kind === 'tall' ? [700, 900] : [900, 900];
  const r = rng(i + 3);
  const light = i % 4 !== 1;
  const bg = light ? '#ffffff' : '#10131c';
  const fg = light ? '#1b2233' : '#e9edf7';
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${bg}"/>`;
  const hex = (cx, cy, rad, fill) => {
    const pts = Array.from({ length: 6 }, (_, k) => [cx + rad * Math.cos((Math.PI / 3) * k + Math.PI / 6), cy + rad * Math.sin((Math.PI / 3) * k + Math.PI / 6)].join(',')).join(' ');
    return `<polygon points="${pts}" fill="${fill}" fill-opacity=".14" stroke="${accent}" stroke-width="5" stroke-linejoin="round"/>`;
  };
  const cols = kind === 'wide' ? 3 : 1;
  const cw = w / cols;
  for (let c = 0; c < cols; c++) {
    const cx = cw * c + cw / 2, cy = h * 0.46;
    s += hex(cx, cy, Math.min(cw, h) * 0.24, accent);
    s += hex(cx + cw * 0.17, cy - h * 0.12, Math.min(cw, h) * 0.12, fg);
    for (let k = 0; k < 5; k++) s += `<circle cx="${cx + (r() - 0.5) * cw * 0.7}" cy="${cy + (r() - 0.5) * h * 0.6}" r="${10 + r() * 18}" fill="${accent}" fill-opacity="${0.35 + r() * 0.5}"/>`;
    if (c < cols - 1) s += `<path d="M${cx + cw * 0.34} ${cy} h${cw * 0.3}" stroke="${fg}" stroke-width="6" stroke-linecap="round"/><path d="M${cx + cw * 0.6} ${cy - 18} l${cw * 0.06} 18 l-${cw * 0.06} 18" fill="none" stroke="${fg}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  s += `<text x="${w / 2}" y="${h - 46}" font-family="Arial,sans-serif" font-size="${Math.round(h * 0.06)}" text-anchor="middle" fill="${fg}">cat. ${(i % 9) + 1} mol %  ·  up to ${90 + (i % 10)}% yield, ${90 + ((i * 3) % 10)}% ee</text></svg>`;
  return s;
}

const today = new Date();
const dayStr = (off) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - off)).toISOString().slice(0, 10);
const offsets = [0, 1, 3, 4, 5, 6, 8, 10];
const perDay = [9, 9, 7];
const byDay = offsets.map(() => []);
let n = 0;
const base = (n) => (n < 9 ? 0 : n < 18 ? 1 : 2);
P.forEach((p, i) => {
  const d = base(i);
  const [journal, title, keywords, topics, abs, na, kind] = p;
  const date = dayStr(offsets[d]);
  const idx = byDay[d].length;
  const online_at = `${date}T${String(Math.max(0, 22 - idx * 2)).padStart(2, '0')}:${String((i * 13) % 60).padStart(2, '0')}:00Z`;
  const doi = `10.${journal === 'chemsci' ? '1039/d6sc' : journal === 'angew' ? '1002/anie' : '1021/jacs'}.${String(100000 + i * 137)}`;
  let toc = null;
  if (kind === 'broken') toc = 'https://invalid.example.invalid/toc-missing.png';
  else if (kind !== 'none') {
    const accent = journals.find((j) => j.id === journal).accent;
    writeFileSync(join(out, 'img', `toc-${i}.svg`), tocSvg(i, accent, kind));
    toc = `/data/img/toc-${i}.svg`;
  }
  byDay[d].push({
    doi, title, journal, date, online_at,
    authors: authorsFor(i + 1, na),
    abstract: abs === null ? null : ABS[abs],
    keywords, topics, toc_image_url: toc, image_source: toc ? 'rss' : null,
    url: `https://doi.org/${doi}`, type: 'article', sources: ['rss', 'crossref'], first_seen_at: online_at,
  });
  n++;
});

// Older days: rotate through the same material (different DOIs, one preprint per day) so seen/feeds/sorting have volume.
for (let d = 3; d < offsets.length; d++) {
  for (let k = 0; k < 10; k++) {
    const i = (d * 7 + k * 3) % P.length;
    const [journal, title, keywords, topics, abs, na, kind] = P[i];
    const date = dayStr(offsets[d]);
    const online_at = `${date}T${String(21 - k).padStart(2, '0')}:${String((i * 17 + k) % 60).padStart(2, '0')}:00Z`;
    const doi = `10.${journal === 'chemsci' ? '1039/d6sc' : journal === 'angew' ? '1002/anie' : '1021/jacs'}.${String(200000 + d * 1000 + k)}`;
    const toc = kind === 'broken' || kind === 'none' || k % 4 === 3 ? null : `/data/img/toc-${i}.svg`;
    const preprint = k === 9;
    byDay[d].push({
      doi, title: k % 2 ? title : `${title} (${d})`, journal, date, online_at,
      authors: authorsFor(i + d, na), abstract: abs === null ? null : ABS[abs], keywords, topics,
      toc_image_url: toc, image_source: toc ? 'rss' : null, url: `https://doi.org/${doi}`,
      type: preprint ? 'preprint' : 'article', sources: ['rss', 'crossref'], first_seen_at: online_at,
    });
    n++;
  }
}

const updated_at = new Date().toISOString();
const days = offsets.map((off, d) => {
  const date = dayStr(off);
  byDay[d].sort((a, b) => (a.online_at < b.online_at ? 1 : -1));
  writeFileSync(join(out, 'papers', `${date}.json`), JSON.stringify(byDay[d], null, 2));
  return { date, file: `papers/${date}.json`, count: byDay[d].length, updated_at };
});
writeFileSync(join(out, 'index.json'), JSON.stringify({ version: 1, generated_at: updated_at, retention_days: 90, journals, days }, null, 2));
console.log(`sample-data: ${n} papers, ${days.length} days -> ${out}`);
