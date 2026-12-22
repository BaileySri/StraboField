// Parsing + presentation helpers for the frontier-rules QAQC structure.
//
// The backend (strabo-qaqc/frontier-rules) writes one structured block per
// spot, dataset, and project into the project-level `qaqc` container:
//
//   qaqc.spots[spotId]     -> {ruling, complete, critical_origin, purposes,
//                              purpose_tiers, purpose_labels, findings, display}
//   qaqc.datasets[dsId]    -> same shape, plus n_spots / n_assessed / child_counts
//   qaqc.project           -> same shape, plus n_datasets / status
//
// Each finding is {rule_id, scope, axis, severity, message, fixability,
// fields, evidence}. `display` is the display-layer payload (tier label,
// 0-100 score, Blocked view) computed by the backend. We keep a fallback to
// the old per-spot `properties.qaqc.notes` blob for data written before the
// structured blocks existed.

// Internal tier order, index is rank. Higher index is better.
export const RULING_ORDER = ['low', 'good', 'great', 'excellent'];
export const RULING_RANK = {low: 0, good: 1, great: 2, excellent: 3};

// User-facing labels (Set A from the display layer). The internal tier is
// never shown directly.
export const RULING_LABELS = {
  low: 'Incomplete',
  good: 'Usable',
  great: 'Well-documented',
  excellent: 'Reuse-ready',
};

export const RULING_COLORS = {
  low: '#c0392b',
  good: '#e67e22',
  great: '#2e8b57',
  excellent: '#1e8449',
};

// Severity vocabulary from the engine.
export const SEVERITY_COLORS = {
  critical: '#c0392b',
  major: '#e67e22',
  minor: '#2471a3',
};
export const SEVERITY_LABELS = {
  critical: 'Critical',
  major: 'Major',
  minor: 'Minor',
};

// Fixability vocabulary, grouped for the "next steps" panel.
export const FIXABILITY_LABELS = {
  edit_in_app: 'Fix in app',
  requires_field_revisit: 'Needs field revisit',
  not_fixable: 'Not fixable',
};

// Human-readable purpose names (kept in sync with the backend map).
export const PURPOSE_LABELS = {
  S0: 'Spot basics',
  S1: 'Structural measurements',
  S2: 'Bedding / way-up',
  S3: '3D structure',
  S4: 'Photo documentation',
  S5: 'Image / basemap annotation',
  S6: 'Sample collection',
  S7: 'Petrologic description',
  S8: 'Sedimentology / strat section',
  S9: 'Trace mapping',
  S10: 'Surface feature',
  S11: 'Rock-unit assignment',
  S12: 'Aggregation / nesting',
  S13: 'Reconnaissance note',
  D0: 'Dataset basics',
  D1: 'Dataset naming',
  D2: 'Dates and campaign structure',
  D3: 'Spot completeness coverage',
  D4: 'Map compilation',
  D5: 'Stratigraphic sections',
  D6: 'Image study',
  D7: 'Sample and lab linkage',
  D8: 'Dataset documentation',
  P0: 'Project basics',
  P1: 'Configured capture program',
  P2: 'Thematic feature inventory',
  P3: 'Interpretive framework / tags',
  P4: 'Relative-chronology framework',
  P5: 'Multi-dataset regional synthesis',
  P6: 'Collaboration',
  P7: 'Standardized capture and reporting',
};

export const purposeLabel = pid => PURPOSE_LABELS[pid] || pid;

export const rulingColor = ruling => RULING_COLORS[ruling] || '#888888';
export const rulingLabel = ruling =>
  (ruling && RULING_LABELS[ruling]) ? RULING_LABELS[ruling] : 'Unknown';

// Parse the legacy notes blob ("Spot completeness: low\n- factor...").
// Only used as a fallback for data written before the structured blocks.
export const parseNotes = (notes) => {
  const result = {ruling: null, factors: []};
  if (!notes || typeof notes !== 'string') return result;
  for (const rawLine of notes.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.toLowerCase().startsWith('spot completeness:')) {
      result.ruling = line.split(':').slice(1).join(':').trim().toLowerCase();
    }
    else if (line.toLowerCase() === 'suggestions:') {
      continue;
    }
    else if (line.startsWith('-')) {
      const factor = line.replace(/^-?\s*/, '').trim();
      if (factor) result.factors.push(factor);
    }
  }
  return result;
};

// Derive the purpose id from a rule_id like "C0.1" or "D10.2".
// The leading letter encodes scope (C=spot -> S, D=dataset -> D, P=project ->
// P) and the number is the purpose index. Returns e.g. "S0" or "D10".
const purposeFromRuleId = (ruleId) => {
  const m = /^([A-Z])(\d+)\./.exec(ruleId || '');
  if (!m) return null;
  const scopeLetter = {C: 'S', D: 'D', P: 'P'}[m[1]];
  return scopeLetter ? `${scopeLetter}${m[2]}` : null;
};

// Group a flat list of findings by purpose id (preserving engine order).
export const groupFindingsByPurpose = (findings, purposeLabels) => {
  const byPurpose = {};
  for (const f of findings || []) {
    const pid = f.purpose || purposeFromRuleId(f.rule_id) || 'general';
    (byPurpose[pid] = byPurpose[pid] || []).push(f);
  }
  const order = Object.keys(byPurpose);
  return order.map(pid => ({
    key: pid,
    label: (purposeLabels && purposeLabels[pid]) || purposeLabel(pid),
    findings: byPurpose[pid],
  }));
};

// Resolve the structured QAQC view from one block (spot/dataset/project).
// Falls back to the legacy notes blob when no structured fields are present.
export const resolveQAQC = (block) => {
  const empty = {
    present: false, ruling: null, complete: null, critical_origin: false,
    criticalOrigins: [], completeness: null, display: null, purposes: [],
    purposeLabels: {},
    findings: [], findingsByPurpose: [], nIssues: 0, nRichness: 0,
    child_counts: null, empty: false, notes: null, timestamp: null,
    version: null, advice: null, mlModel: null,
  };
  if (!block || typeof block !== 'object') return empty;

  // Legacy per-spot shape: only a notes blob, no structured fields.
  if (typeof block.notes === 'string' && !block.ruling) {
    const parsed = parseNotes(block.notes);
    const factors = parsed.factors.map(msg => ({
      rule_id: 'legacy', scope: 'spot', axis: 'completeness',
      severity: 'minor', message: msg, fixability: 'edit_in_app',
      fields: [], evidence: {},
    }));
    return {
      ...empty,
      present: parsed.ruling !== null || factors.length > 0,
      ruling: parsed.ruling,
      complete: parsed.ruling ? RULING_RANK[parsed.ruling] >= RULING_RANK.good : null,
      findings: factors,
      findingsByPurpose: groupFindingsByPurpose(factors),
      nIssues: factors.length,
      notes: block.notes,
      timestamp: block.timestamp || null,
      version: block.version || null,
      advice: block.advice || null,
      mlModel: block.ml_model || null,
    };
  }

  const findings = block.findings || [];
  const completeness = findings.filter(f => f.axis === 'completeness');
  const richness = findings.filter(f => f.axis === 'richness');
  const purposeLabels = block.purpose_labels || {};

  return {
    present: true,
    ruling: block.ruling || null,
    complete: typeof block.complete === 'boolean' ? block.complete : null,
    critical_origin: !!block.critical_origin,
    // For dataset blocks this lists the spots whose critical_origin caps the
    // dataset. For project blocks it lists the datasets, each with its own
    // spot_origins one level deeper.
    criticalOrigins: Array.isArray(block.critical_origins)
      ? block.critical_origins : [],
    // Per-tier spot counts plus the completeness score, dataset blocks only.
    completeness: (block.completeness && typeof block.completeness === 'object')
      ? block.completeness : null,
    display: block.display || null,
    purposes: (block.purposes || []).map(pid => ({
      id: pid,
      label: purposeLabels[pid] || purposeLabel(pid),
      tier: (block.purpose_tiers || {})[pid] || null,
    })),
    purposeLabels,
    findings,
    findingsByPurpose: groupFindingsByPurpose(findings, purposeLabels),
    nIssues: completeness.length,
    nRichness: richness.length,
    child_counts: block.child_counts || null,
    empty: !!block.empty,
    notes: block.notes || null,
    timestamp: block.timestamp || null,
    version: block.version || null,
    advice: block.advice || null,
    mlModel: block.ml_model || null,
  };
};

// Percentage of completeness for the spot header.
export const completenessPercent = (block) => {
  const ml = block?.ml_model;
  if (ml && typeof ml.probability_complete === 'number') {
    return Math.round(ml.probability_complete * 100);
  }
  if (typeof block?.complete === 'boolean') {
    return block.complete ? 100 : 0;
  }
  return null;
};
