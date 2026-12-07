"""Chemistry filter for generalist journals (journals.yaml `scope: chemistry`). Pure functions, no I/O.

Decision order (see `classify`):
  (a) OpenAlex primary topic (field / subfield), when OpenAlex already knows the paper:
        - hard chemistry field/subfield  -> keep
        - "soft" chemistry-adjacent subfield (e.g. Biochemistry, batteries, 2D materials) -> keep only if the
          keyword score reaches SOFT_MIN
        - any other topic (Medicine, Physics, Neuroscience, ...) -> drop unless the keyword score is
          overwhelming (OVERRIDE_MIN): OpenAlex mislabels some chemistry papers
  (b) no OpenAlex topic -> transparent keyword classifier on title + abstract: weighted English terms minus
      strong non-chemistry signals; keep when score >= KEEP_MIN (>= KEEP_MIN_TITLE_ONLY without abstract).
  (c) nature.com landing-page subjects (only when the page was fetched anyway, i.e. for papers kept by
      (a)/(b)): `subjects_decision` can still drop a keyword-kept paper whose subjects are clearly not chemistry.

Every decision carries a short human-readable reason (for pipeline/state/chemfilter_log.jsonl / --explain).
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

# ------------------------------------------------------------------ (a) OpenAlex topics
# OpenAlex hierarchy: domain > field > subfield > topic. We use field + subfield of the primary topic.
HARD_FIELDS = {"Chemistry", "Chemical Engineering"}
# Measured on 1,200 Nature Commun./Nature papers: OpenAlex "Materials Chemistry" and "Spectroscopy" are bags of
# solid-state-physics / device / proteomics papers (MoTe2 emitters, diamond masers, histone proteoforms), so they
# are SOFT (need keyword support) even though they sit under the Chemistry/Materials umbrella.
SOFT_IN_CHEM_FIELD = {"Spectroscopy"}
# Chemical Engineering subfields that are not really chemistry papers
SOFT_IN_HARD_FIELD = {"Bioengineering", "Fluid Flow and Transfer Processes", "Chemical Health and Safety", "Spectroscopy"}
HARD_SUBFIELDS = {
    # field Chemistry (also covered by HARD_FIELDS; listed for documentation)
    "Analytical Chemistry", "Electrochemistry", "Inorganic Chemistry", "Organic Chemistry",
    "Physical and Theoretical Chemistry", "Chemistry (miscellaneous)", "Filtration and Separation",
    # chemistry subfields living in other fields
    "Catalysis", "Polymers and Plastics",
    "Colloid and Surface Chemistry", "Process Chemistry and Technology", "Organic Chemistry",
}
# Chemistry-adjacent: only with supporting keywords (Biochemistry catches lots of pure biology).
SOFT_SUBFIELDS = {
    "Environmental Chemistry",
    "Materials Chemistry", "Spectroscopy", "Water Science and Technology", "Environmental Engineering",
    "Electrical and Electronic Engineering",
    "Biochemistry", "Biomaterials", "Surfaces, Coatings and Films", "Ceramics and Composites",
    "Electronic, Optical and Magnetic Materials", "Metals and Alloys", "Atomic and Molecular Physics, and Optics",
    "Fuel Technology", "Energy Engineering and Power Technology", "Renewable Energy, Sustainability and the Environment",
    "Geochemistry and Petrology", "Drug Discovery", "Pharmaceutical Science", "Structural Biology",
    "Condensed Matter Physics", "Nuclear Energy and Engineering", "Biophysics", "Molecular Biology",
}

# ------------------------------------------------------------------ (b) keyword classifier
KEEP_MIN = 4.0              # with abstract
KEEP_MIN_TITLE_ONLY = 3.0   # no abstract available (Nature feed items before Crossref/OpenAlex catch up)
SOFT_MIN = 3.5              # OpenAlex soft subfield + this much keyword evidence
SOFT_STRICT_MIN = 6.0       # physics/biology-flavoured soft subfields need much more
SOFT_STRICT = {"Atomic and Molecular Physics, and Optics", "Condensed Matter Physics", "Biophysics", "Molecular Biology",
               "Nuclear Energy and Engineering", "Structural Biology", "Electrical and Electronic Engineering"}
OVERRIDE_MIN = 6.0          # OpenAlex says non-chemistry but the text is overwhelmingly chemical

# (regex, weight). Matched on lower-cased text with unicode dashes normalised to "-".
POSITIVE: list[tuple[str, float]] = [
    (r"catal(?:y[sz]|ytic)", 3.0),                       # catalysis, catalyst(s), catalytic, catalyze(d)
    (r"enantio", 3.0), (r"asymmetric (?:synthesis|catalysis|hydrogenation|induction|transformation|\w+ation)", 3.0),
    (r"total synthesis|late-stage|retrosynthe", 4.0),
    (r"stereo(?:selective|specific|chemistry|center)|diastereo|regioselective|chemoselective", 3.0),
    (r"cross-coupling|cross-electrophile|buchwald|suzuki|heck reaction", 4.0),
    (r"\bc\(sp[23]?\)|c-h (?:bond|activation|functionali|borylation|arylation|amination|oxidation|insertion)", 4.0),
    (r"photoredox|photocataly|electrocataly|biocataly|organocataly", 4.0),
    (r"organometallic|metallacycle|carbene|palladium|rhodium|iridium|ruthenium|nickel-catalyzed|copper-catalyzed", 3.0),
    (r"\b(?:ketones?|aldehydes?|alkenes?|alkynes?|alkyl|aryl|amides?|esters?|olefins?|heterocycl\w*|arenes?|"
     r"nucleophil\w*|electrophil\w*|radicals?|carboxylic|boron\w*|silyl|fluorinat\w*|halogenat\w*)\b", 2.0),
    (r"\bligands?\b|coordination (?:complex|polymer|chemistry|sphere)|metal complex|transition[- ]metal|"
     r"\bmetal-ligand", 2.0),
    (r"synthes[ie]s\b|synthetic (?:method|route|strategy|chemistry|access|approach)|synthesi[sz]ed\b|\bsynthesi[sz]e\b", 1.5),
    (r"\breactions?\b|reactivity|reaction mechanism|reaction pathway", 1.0),
    (r"chemical (?:reaction|bond|synthesis|space|biology)|chemistry|\bchemical\b", 1.2),
    (r"\bpolymers?\b|polymeri[sz]\w*|\bmonomers?\b|copolymer|macromolec", 2.5),
    (r"metal-organic framework|covalent organic framework|\bmofs?\b|\bcofs?\b|zeolite|porous (?:material|organic|carbon)|"
     r"supramolecular|macrocycl\w*|host-guest|self-assembl", 3.5),
    (r"\bnmr\b|spectroscop\w*|spectromet\w*|\bx-ray (?:diffraction|absorption|crystal)|crystallograph\w*|"
     r"\bepr\b|raman|\bftir\b|infrared spectr", 1.5),
    (r"\bcrystal(?:s|line)?\b|single-crystal|polymorph|\bco-?crystal", 1.5),
    (r"\boxidation\b|\breduction\b|\bredox\b|\boxidative\b|\bhydrogenation\b|\bdehydrogenation\b|\bepoxid\w*", 1.5),
    (r"electrochemi\w*|electrolyte|electrode|\bbatter(?:y|ies)\b|\bsupercapacitor|fuel cell|water splitting|"
     r"hydrogen evolution|oxygen evolution|co2 reduction|co2 electro\w*|electroreduction|faradaic", 2.5),
    (r"\bmolecul\w*|molecular (?:structure|design|orbital|catalyst)|small molecule", 0.8),
    (r"\bbonds?\b|bonding|hydrogen bond|covalent|\bionic\b|\banion|\bcation", 1.0),
    (r"density functional|\bdft\b|ab initio|computational chemistry|potential energy surface|transition state", 3.0),
    (r"natural products?|alkaloid|terpen\w*|\bpeptides?\b|glycos\w*|nucleoside|chemical probe|bioconjugat\w*|"
     r"click chemistry|bioorthogonal", 2.5),
    (r"nanoparticles?|nanocrystal|nanocluster|nanomaterial|quantum dots?|perovskites?|\bmxenes?\b|graphene|"
     r"photoluminescen\w*|phosphorescen\w*|fluorophore|\bdyes?\b|chromophore|photosensiti\w*", 1.2),
    (r"\badsorption|\badsorbent|sorbent|\bsolvents?\b|\bsolvation|\bcatholyte|\bsolubility|ionic liquid", 1.5),
    (r"\bammonia\b|\bhydrogen peroxide\b|syngas|methane|\bcarbon dioxide\b|\bco2\b|\bn2 (?:fixation|reduction)|"
     r"nitrogen fixation|\bh2o2\b|\bh2\b", 1.2),
    (r"\benzymes?\b|enzymatic|biosynthe\w*|\bmetalloenzyme", 0.8),
    (r"\bisotop\w*|\bdeuterat\w*|\bphotochem\w*|photolysis|excited state|triplet|singlet oxygen|energy transfer", 1.5),
    (r"\bprotein\b.{0,40}\bligand design|covalent inhibitor|\bpharmacophore|medicinal chemistry", 2.0),
]
# strong non-chemistry signals
NEGATIVE: list[tuple[str, float]] = [
    (r"\bpatients?\b|\bclinical\b|\bcohorts?\b|\btrials?\b|randomi[sz]ed|\bhospital|\bsurgery|\bdisease\b|\bdiagnos\w*|"
     r"\bmortality|\bepidemi\w*|\bpandemic|\bcovid|\bsars-cov", -4.0),
    (r"\bmice\b|\bmouse\b|\brats?\b|\bzebrafish|\bdrosophila|\bmacaque|\bprimates?\b|in vivo\b|\bneurons?\b|\bneural\b|"
     r"\bbrain\b|\bcortex|\bcortical|\bsynap\w*|\bhippocamp\w*|\bbehaviou?r\w*|\bcognit\w*", -3.5),
    (r"\bgalax\w*|\bstellar\b|\bstars?\b|\bexoplanet\w*|\bcosmolog\w*|\bblack holes?\b|\bgravitational wave|\bdark matter|"
     r"\bpulsar|\bsupernova|\btelescope|\basteroid|\bsolar system|\bplanetary|\bmars\b", -5.0),
    (r"\bclimate\b|\becosystem\w*|\bspecies\b|\bbiodiversity|\bforests?\b|\bocean\w*|\bglacier|\bsea ice|\bwildlife|"
     r"\bphytoplankton|\bsoil microb|\bpopulation (?:dynamics|genetic)|\bevolution\w*|\bphylogen\w*|\bfossil", -3.0),
    (r"\bcancers?\b|\btumou?rs?\b|\bimmun\w*|\bt cells?\b|\bb cells?\b|\bantibod\w*|\binfect\w*|\bvirus\w*|\bviral\b|"
     r"\bpathogen\w*|\bmacrophage|\bvaccin\w*|\bmetasta\w*|\bmicrobiome|\bmicrobiota", -3.5),
    (r"\bgene expression|\bgenom\w*|\btranscript(?:ome|ional|ion factor)|\bcrispr|\bmutations?\b|\bchromatin|\bgwas\b|"
     r"\bsingle-cell|\bcell types?\b|\bstem cells?\b|\bepigenet\w*|\bsignal(?:l)?ing pathway|\bphosphorylation cascade", -3.5),
    (r"\bsocial\b|\beconom\w*|\bpolicy|\bsurvey\b|\bgovernance|\bpolitic\w*|\bpublic health|\bgender\b|\bhistor\w+ of\b", -3.0),
    (r"\bearthquake|\bseismic|\bvolcan\w*|\btectonic|\bmagma|\bmantle\b|\bsubduction|\bsediment\w*|\bhydrolog\w*", -4.0),
    (r"\bqubits?\b|quantum (?:computing|computer|processor|error|simulation|entanglement)|superconducting (?:circuit|qubit)|"
     r"topological (?:insulator|order|phase)|\bmoir[eé]\b|spin liquid|superfluid|bose-einstein", -3.0),
    (r"neutrons?|nucle(?:on|ar (?:structure|physics|reaction))|protons?|quarks?|hadron|beta decay", -4.0),
    (r"deep learning|\blanguage models?\b|\bllms?\b|reinforcement learning|\bimage classification", -2.0),
    (r"\bplants?\b|\barabidopsis|\bcrops?\b|\bagricultur\w*|\bfungal|\bfungi\b|\bmetabolic (?:disease|syndrome)|\bobesity|"
     r"\bdiabetes|\binsulin\b|\bneurodegenerat\w*|\balzheimer|\bparkinson", -3.0),
]
_POS = [(re.compile(p), w) for p, w in POSITIVE]
_NEG = [(re.compile(p), w) for p, w in NEGATIVE]
_DASHES = str.maketrans({"‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "−": "-",
                         "₂": "2", "₃": "3", "₄": "4"})


def _norm(text: str | None) -> str:
    return (text or "").lower().translate(_DASHES)


def keyword_score(title: str | None, abstract: str | None) -> tuple[float, list[str]]:
    """Weighted keyword score. Per term: weight * sqrt(occurrences capped at 3) (diminishing returns),
    +50 % of the weight when the term occurs in the title. Returns (score, top evidence strings)."""
    t, a = _norm(title), _norm(abstract)
    full = t + " . " + a
    total = 0.0
    ev: list[tuple[float, str]] = []
    for rx, w in _POS + _NEG:
        n = len(rx.findall(full))
        if not n:
            continue
        c = w * math.sqrt(min(n, 3))
        if rx.search(t):
            c += 0.5 * w
        total += c
        m = rx.search(full)
        ev.append((abs(c), f"{c:+.1f} {m.group(0).strip()[:24]!r}"))
    ev.sort(reverse=True)
    return round(total, 2), [e for _, e in ev[:6]]


@dataclass(frozen=True)
class Decision:
    keep: bool
    reason: str
    basis: str  # "oa" (OpenAlex topic decided) | "kw" (keywords decided) | "page" (nature.com subjects)
    score: float = 0.0
    evidence: tuple = field(default_factory=tuple)

    def to_dict(self) -> dict:
        return {"keep": self.keep, "reason": self.reason, "basis": self.basis, "score": self.score,
                "evidence": list(self.evidence)}


def oa_class(primary_field: str | None, primary_subfield: str | None) -> str | None:
    """'hard' | 'soft' | 'other' | None (OpenAlex has no topic yet)."""
    if not primary_field and not primary_subfield:
        return None
    if primary_subfield in SOFT_IN_HARD_FIELD:
        return "soft"
    if primary_field in HARD_FIELDS or primary_subfield in HARD_SUBFIELDS:
        return "hard"
    if primary_subfield in SOFT_SUBFIELDS:
        return "soft"
    return "other"


def classify(title: str | None, abstract: str | None = None, primary_field: str | None = None,
             primary_subfield: str | None = None) -> Decision:
    score, ev = keyword_score(title, abstract)
    evt = tuple(ev)
    cls = oa_class(primary_field, primary_subfield)
    topic = f"{primary_field}/{primary_subfield}"
    if cls == "hard":
        return Decision(True, f"OpenAlex {topic}", "oa", score, evt)
    if cls == "soft":
        if score >= (SOFT_STRICT_MIN if primary_subfield in SOFT_STRICT else SOFT_MIN):
            return Decision(True, f"OpenAlex {topic} (soft) + keywords {score}", "oa", score, evt)
        return Decision(False, f"OpenAlex {topic} (soft) without keyword support ({score})", "oa", score, evt)
    if cls == "other":
        if score >= OVERRIDE_MIN:
            return Decision(True, f"OpenAlex {topic} overridden by keywords {score}", "oa", score, evt)
        return Decision(False, f"OpenAlex {topic}", "oa", score, evt)
    need = KEEP_MIN if (abstract or "").strip() else KEEP_MIN_TITLE_ONLY
    if score >= need:
        return Decision(True, f"keywords {score} >= {need}", "kw", score, evt)
    return Decision(False, f"keywords {score} < {need}", "kw", score, evt)


# ------------------------------------------------------------------ (c) nature.com subjects
_CHEM_SUBJECT_RE = re.compile(
    r"chemi|catalys|synthe|polymer|molecul|crystal|spectroscop|electrochem|materials? science|nanoscience|"
    r"nanotechnology|nanoparticle|photochem|organic|inorganic|supramolecular|solid-state|energy|batteries|"
    r"physical sciences|green chemistry|surface|porous|biocatal|biochem|chemical", re.I)
_NONCHEM_SUBJECT_RE = re.compile(
    r"neuro|cancer|immun|genetic|genom|cell biology|ecology|evolution|astronom|planetary|climate|geolog|"
    r"epidemiolog|disease|medical|psycholog|social|economic|microbiolog|developmental|zoolog|plant|stem cell|"
    r"quantum|cosmolog|earth|ocean|health", re.I)


def subjects_decision(subjects: list[str]) -> bool | None:
    """Nature subject terms of a fetched page. True = chemistry confirmed, False = clearly not chemistry,
    None = no subjects / unsure (keep the earlier decision). Chemistry terms win over other terms."""
    subs = [s for s in (subjects or []) if s]
    if not subs:
        return None
    if any(_CHEM_SUBJECT_RE.search(s) and not _NONCHEM_SUBJECT_RE.search(s) for s in subs):
        return True
    if any(_NONCHEM_SUBJECT_RE.search(s) for s in subs):
        return False
    return None
