import type { Paper } from './types';

/**
 * Research areas, assigned in the browser from the title, abstract, keywords and OpenAlex topics. A paper can be in
 * several (or none). Each rule is a list of [pattern, weight]; a category applies when the weighted hits reach
 * THRESHOLD (3), title hits counting double: one strong cue or two weaker ones are needed. Patterns are matched on lower-case text with dashes and Greek normalized.
 */
export interface Category {
  id: string;
  label: string;
  short: string;
  color: string;
}

export const CATEGORIES: readonly Category[] = [
  { id: 'methodology', label: 'Synthetic Methodology & Catalysis', short: 'Methodology', color: '#5B9CF2' },
  { id: 'total-synthesis', label: 'Total Synthesis', short: 'Total synthesis', color: '#E07A5F' },
  { id: 'medchem', label: 'Medicinal Chemistry', short: 'Med chem', color: '#E15D8A' },
  { id: 'physical-organic', label: 'Physical Organic Chemistry', short: 'Phys org', color: '#9B8AF4' },
  { id: 'computational', label: 'Computational Organic Chemistry', short: 'Computational', color: '#4FC1D9' },
  { id: 'organometallic', label: 'Organometallic Chemistry', short: 'Organometallic', color: '#C9A227' },
  { id: 'process', label: 'Process Chemistry', short: 'Process', color: '#8A9BA8' },
  { id: 'photo-electro', label: 'Organic Photo- & Electrochemistry', short: 'Photo/electro', color: '#F2B33D' },
  { id: 'green', label: 'Green Chemistry', short: 'Green', color: '#5DBB63' },
  { id: 'materials', label: 'Polymers & Organic Materials', short: 'Materials', color: '#B072D8' },
  { id: 'supramolecular', label: 'Supramolecular Chemistry', short: 'Supramolecular', color: '#3FB8A4' },
];

export const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));
const THRESHOLD = 3;

type Rule = [RegExp, number];
const w = (re: RegExp, weight = 1): Rule => [re, weight];

const RULES: Record<string, Rule[]> = {
  methodology: [
    w(/\bcatal(?:ys[ie]s|ytic|y[sz]ed|y[sz]ing|yst)/, 1),
    w(/\b(?:enantio|diastereo|regio|chemo|stereo|site)-?selectiv/, 1),
    w(/\basymmetric\b/, 1),
    w(/\bcross-coupling|\bcoupling reaction/, 2),
    w(/\bc-h (?:activation|functionali[sz]ation|bond functionali[sz]ation|arylation|alkylation|amination|borylation)/, 2),
    w(/\b(?:hydro|carbo|amino|oxy|di)?functionali[sz]ation\b/, 1),
    // a named transformation in the title is enough
    w(/\b(?:(?:benz)?annulations?|cycloadditions?|cyclizations?|olefinations?|aminations?|borylations?|silylations?|halogenations?|chlorinations?|brominations?|iodinations?|fluorinations?|azidations?|diazotizations?|peptide synthesis|solid-phase synthesis|ligations?|trifluoromethylations?|arylations?|alkylations?|allylations?|alkenylations?|acylations?|hydrogenations?|hydroaminations?|hydroborations?|hydrosilylations?|carbonylations?|carboxylations?|deoxygenations?|dearomati[sz]ations?|desymmetri[sz]ations?|ring-opening|ring expansions?|skeletal (?:editing|transformation)|glycosylations?|cyclopropanations?|aziridinations?|epoxidations?|metathesis|domino|multicomponent|sigmatropic|smiles|ugi|strecker|pictet-spengler|diels-alder|aldol|michael addition|mannich|wittig|heck|suzuki|sonogashira|buchwald|click reaction|cross-electrophile|decarboxylative|deaminative|deacylative|defluorinative|desulfonylative|bond (?:formation|cleavage|activation))\b/, 2),
    w(/\b(?:synthesis of|access to|approach to|route to|entry to|construction of|preparation of|synthons?|reagents?|one-pot|modular|divergent|room-temperature|metal-free|radicals?|rearrangements?|oxidations?|oxidative|reductions?|reductive|couplings?|insertions?|cascades?)\b|-(?:mediated|promoted|triggered|enabled|catalyzed|catalysed)\b/, 1),
    w(/\borganocataly/, 2),
    w(/\bsynthetic (?:method|strategy|approach|utility|route)/, 1),
    w(/\bsubstrate scope|\bbroad scope|\bfunctional group tolerance/, 2),
    w(/\bgram-scale|\blate-stage/, 1),
  ],
  'total-synthesis': [
    w(/\btotal synthes[ie]s\b/, 3),
    w(/\bformal synthes[ie]s\b/, 3),
    w(/\bnatural products?\b/, 1),
    w(/\b(?:alkaloids?|terpen(?:e|oid)s?|diterpen|sesquiterpen|triterpen|meroterpen|polyketides?|macrolides?|steroids?|indole alkaloid)/, 1),
    w(/\bbioinspired synthesis|\bbiomimetic synthesis|\bchemoenzymatic synthesis/, 2),
    // biosynthesis papers (enzymes, gene clusters) name the same natural-product classes
    w(/\bbiosynth|\bsynthases?\b|\bgene clusters?|\bbgcs?\b/, -1.5),
    w(/\bsynthesis of \([+-]\)-|\([+-]\)-[a-z]+(?:ine|ol|one|ide|in)\b/, 0.5),
  ],
  medchem: [
    w(/\bmedicinal chemistry|\bdrug (?:discovery|design|candidate|development)/, 3),
    w(/\binhibitors?\b|\binhibition of\b/, 1),
    w(/\b(?:anticancer|antitumou?r|antibacterial|antibiotic|antiviral|antifungal|antimalarial|anti-inflammatory|antiproliferative|cytotoxic)/, 2),
    w(/\b(?:kinase|protease|receptor (?:agonist|antagonist)|agonists?|antagonists?|protac|degraders?|prodrug|pharmacophore)/, 1),
    w(/\bstructure-activity relationship|\bsar\b|\bic50\b|\bec50\b|\bin vivo\b|\bpharmacokinetic|\bbioavailab|\bclinical/, 1),
    w(/\bbioactive|\bdrug-like|\bdrugs?\b|\btherapeutic|\bpharmaceuticals?\b/, 1),
    w(/\bpharmacology|\bpharmaceutical science|\bdrug discovery/, 1),
  ],
  'physical-organic': [
    w(/\bphysical organic/, 3),
    w(/\bmechanis(?:m|tic)\b/, 1),
    w(/\bmechanistic (?:studies|study|investigation|insights?|analysis)|\breaction mechanism/, 2),
    w(/\bkinetic (?:isotope|analysis|studies|resolution)|\bkie\b|\brate-determining|\brate constant/, 1),
    w(/\bhammett|\bfree energy relationship|\bthermodynamic|\bactivation (?:energy|barrier|parameters)/, 2),
    w(/\breactive intermediates?|\bcarbocation|\bcarbanion|\bradical cation|\bradical clock|\bdiradical/, 1),
    w(/\baromaticity|\bantiaromatic|\bstereoelectronic|\bconformational (?:analysis|preference)|\bnoncovalent interaction|\bhydrogen bond(?:ing)? strength|\bhalogen bond|\bchalcogen bond/, 2),
    w(/\bspectroscop(?:y|ic) (?:studies|investigation|evidence)|\bin situ (?:nmr|ir|spectroscopy)/, 1),
  ],
  computational: [
    w(/\bdensity functional theory|\bdft\b|\bab initio|\bquantum (?:chemical|chemistry|mechanical)|\bcomputational (?:study|studies|chemistry|investigation|analysis|modeling|modelling)/, 2),
    w(/\bcalculations?\b|\bcomputed|\btheoretical (?:study|studies|investigation|analysis)/, 1),
    w(/\bmolecular dynamics|\bmachine learning|\bdeep learning|\bneural network|\bartificial intelligence|\bdata-driven|\bin silico|\bvirtual screening|\bdocking\b/, 2),
    w(/\btransition state|\bpotential energy surface|\breaction path|\benergy decomposition/, 1),
    w(/\bcomputational chemistry\b/, 1),
  ],
  organometallic: [
    w(/\borganometallic/, 3),
    // a metal name alone is not enough (oxides, alloys, single-atom catalysts, batteries)
    w(/\b(?:palladium|nickel|rhodium|iridium|ruthenium|cobalt|copper|gold|silver|iron|manganese|platinum|zinc|titanium|zirconium|chromium|molybdenum|tungsten|rhenium|osmium|magnesium|lithium)[- ](?:catal|complex|mediated|hydride|carbene|alkyl|aryl|enolate|amide|alkoxide)/, 2),
    w(/\b(?:pd|ni|rh|ir|ru|co|cu|au|fe|mn|pt|ag|zn|mg)(?:\([0iv]+\))?-(?:catal|mediated|complex|hydride)/, 2),
    w(/\bmetallacycl|\bpincer|\bn-heterocyclic carbene|\bnhc\b|\boxidative addition|\breductive elimination|\btransmetal|\bmigratory insertion|\bbeta-hydride|\bcyclometal|\bheterometallic|\bbimetallic complex/, 2),
    w(/\bmetal complex|\btransition[- ]metal|\bmetal-ligand|\bligand design|\bcomplexes\b|\bligands?\b/, 1),
    w(/\bmain[- ]group|\bfrustrated lewis pair|\bboryl|\bsilylene|\bphosphinidene|\bgermylene|\baluminum\b|\baluminium\b/, 1),
  ],
  process: [
    w(/\bprocess (?:chemistry|development|research|safety|optimi[sz]ation)|\broute (?:development|scouting)/, 3),
    w(/\bscale-up|\bscalable|\bkilogram|\bmultigram|\bmulti-gram|\bdecagram|\bmanufactur|\bindustrial(?:ly)?/, 1),
    w(/\bcontinuous[- ]flow|\bflow chemistry|\bflow reactor|\btelescoped|\bcommercial (?:route|scale)|\bpilot plant|\bapi\b/, 1),
    w(/\bcost-effective|\bimpurit(?:y|ies) (?:control|profile)|\bcrystalli[sz]ation development|\bsafety assessment/, 1),
  ],
  'photo-electro': [
    w(/\bphotoredox|\bphoto(?:catalys|catalyt|chemi|chemical|induced|mediated|sensiti[sz]|isomeri[sz]|switch|cycli[sz]|cleav|uncag)/, 2),
    w(/\bvisible[- ]light|\blight-(?:driven|induced|mediated|promoted)|\bexcited[- ]state|\benergy transfer catalysis|\btriplet\b|\bsinglet oxygen|\buv light|\birradiation/, 1),
    // organic electrochemistry; water splitting, OER or batteries alone are not
    w(/\belectro(?:synthe|organic)|\borganic electro|\bpaired electrolysis|\belectrochemical (?:synthesis|oxidation|reduction|coupling|functionali|c-h|fluorination|amination|carboxylation|cyclization|dearomati)|\banodic oxidation|\bcathodic reduction/, 3),
    w(/\belectro(?:chemi|catal|reduct|oxidat)|\bat the anode|\bat the cathode/, 1),
    w(/\bphotophysic|\bluminescen|\bfluorescen|\bphosphorescen|\bthermally activated delayed fluorescence|\btadf\b/, 1),
  ],
  green: [
    w(/\bgreen chemistry|\benvironmentally (?:benign|friendly)|\beco-friendly/, 3),
    w(/\bsustainab/, 1),
    w(/\bsolvent-free|\bin water\b|\baqueous media|\bon water\b|\bwater as (?:a )?solvent|\bmechanochem|\bball[- ]mill/, 2),
    w(/\bbiomass|\brenewable|\blignin|\bcellulose|\bbio-based|\bwaste\b|\brecycl|\bupcycl|\bdepolymeri[sz]|\bcircular/, 1),
    w(/\batom[- ]econom|\bco2 (?:utili[sz]ation|fixation|conversion|reduction|capture)|\bcarbon dioxide (?:utili[sz]ation|fixation|conversion|reduction)/, 2),
    w(/\bbiocataly|\benzymatic|\benzymes?\b|\bearth-abundant|\bmetal-free/, 1),
  ],
  materials: [
    w(/\bpolymers?\b|\bpolymeri[sz]|\bcopolymer|\bmacromolec|\bpolyolefin|\bpolyester|\bplastics?\b/, 2),
    w(/\bcovalent organic frameworks?|\bcofs?\b|\bmetal-organic frameworks?|\bmofs?\b|\bporous (?:materials|frameworks|organic)/, 2),
    w(/\borganic (?:semiconductor|electronics|materials|solar cell|photovoltaic|light-emitting)|\boled|\boptoelectronic|\bconjugated (?:polymer|material|molecule)|\bcharge transport/, 2),
    w(/\bhydrogels?|\bnanomaterial|\bthin films?|\bliquid crystal|\bgraphene|\bcarbon nanotube|\borganic cages?\b|\bporous organic|\bionic liquid|\belastomer|\bionic skin/, 2),
    w(/\bmaterials?\b|\bnanoparticles?|\bbatter(?:y|ies)\b|\belectrodes?\b|\bperovskite|\bdyes?\b/, 1),
    w(/\bmaterials science|\bmaterials chemistry|\bpolymer science/, 1),
  ],
  supramolecular: [
    w(/\bsupramolecular/, 3),
    w(/\bhost-guest|\bmolecular recognition|\banion recognition|\bbinding constant|\bself-assembl|\bself-sort/, 2),
    w(/\bmacrocycl|\bcages?\b|\brotaxane|\bcatenane|\bmechanically interlocked|\bmolecular machines?|\bmolecular motors?|\bfoldamer|\bhelicate/, 2),
    w(/\bcucurbituril|\bcyclodextrin|\bpillar\[?n?\]?arene|\bcalixarene|\bcrown ether|\bcryptand|\bcoordination cage|\bmetallacage|\bmetallacycle/, 2),
    w(/\bnoncovalent|\bhydrogen-bonded (?:framework|assembl)|\bdynamic covalent|\bmolecular container/, 1),
  ],
};

/** Lower-case, Unicode dashes and minus signs to "-", Greek letters spelled out, whitespace collapsed. */
export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‐-―−﹣－]/g, '-')
    .replace(/α/g, 'alpha')
    .replace(/β/g, 'beta')
    .replace(/\s+/g, ' ');
}

function score(rules: Rule[], title: string, body: string): number {
  let s = 0;
  for (const [re, weight] of rules) {
    if (re.test(title)) s += 2 * weight;
    else if (re.test(body)) s += weight;
  }
  return s;
}

const cache = new WeakMap<object, string[]>();

/** Category ids of a paper, in CATEGORIES order. */
export function categorize(p: Pick<Paper, 'title' | 'abstract' | 'keywords' | 'topics'>): string[] {
  const hit = cache.get(p);
  if (hit) return hit;
  const title = normalizeText(p.title);
  const body = normalizeText([p.abstract ?? '', p.keywords.join('; '), p.topics.join('; ')].join(' \n '));
  const out = CATEGORIES.filter((c) => score(RULES[c.id], title, body) >= THRESHOLD).map((c) => c.id);
  cache.set(p, out);
  return out;
}

export function categoryLabel(id: string): string {
  return CATEGORIES.find((c) => c.id === id)?.label ?? id;
}

export function categoryColor(id: string): string {
  return CATEGORIES.find((c) => c.id === id)?.color ?? '#8A8F98';
}

export function categoryShort(id: string): string {
  return CATEGORIES.find((c) => c.id === id)?.short ?? id;
}
