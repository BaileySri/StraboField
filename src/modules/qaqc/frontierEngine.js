/**
 * frontierEngine.js
 *
 * JavaScript port of the frontier-rules QAQC engine (strabo-qaqc/frontier_rules.py).
 *
 * PROTOTYPE SCOPE
 *   This is a working slice, not a complete port. It implements the spot-level
 *   rules for purposes S0-S4 (container baseline, structural measurement,
 *   bedding/way-up, 3D structure, photo documentation) plus the shared tier
 *   computation. The full Python engine covers S0-S13 at the spot level and
 *   D0-D8 / P0-P7 at the dataset and project levels; those are not ported here.
 *
 *   The parity harness (parity_harness.js) compares this port against the Python
 *   engine's output for exactly this slice, on the example project.
 *
 * WHY COMMONJS
 *   The React Native app uses ESM `import`, but that only runs under the RN
 *   bundler. This module is CommonJS so it runs under plain `node` for the
 *   offline parity harness. When it is later wired into the app, the bundler
 *   handles ESM/CJS interop.
 *
 * HOW TO RUN
 *   node -e "const {FrontierRules}=require('./frontierEngine'); ..."
 *   or via the harness:  node parity_harness.js <project.json> <python_truth.json>
 */

'use strict';

// Tier order, index is rank. Higher index is better.
const TIER_ORDER = ['low', 'good', 'great', 'excellent'];
const TIER_RANK = {};
TIER_ORDER.forEach((t, i) => { TIER_RANK[t] = i; });

// Richness thresholds for purpose tier computation.
const R_GREAT = 0.50;
const R_EXCELLENT = 0.80;

// Placeholder name pattern (case-insensitive). Mirrors the Python regex.
const PLACEHOLDER = /^(untitled|default|new\s*dataset|dataset\s*\d*)$/i;
const BARE_DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

// Observation blocks that make a spot non-empty (S1-S11 plus notes).
const OBSERVATION_BLOCKS = [
  'orientation_data', '_3d_structures', 'images', 'samples',
  'pet', 'sed', 'trace', 'surface_feature', 'rock_unit', 'notes',
];

// A single rule finding at the spot, dataset, or project level.
class Finding {
  constructor(ruleId, scope, axis, severity, message, fixability, fields) {
    this.rule_id = ruleId;
    this.scope = scope;          // "spot" | "dataset" | "project"
    this.axis = axis;            // "completeness" | "richness"
    this.severity = severity;    // "critical" | "major" | "minor"
    this.message = message;
    this.fixability = fixability || 'edit_in_app';
    this.fields = fields || [];
    this.evidence = {};
  }
}

// --- helpers ---------------------------------------------------------------

// A value is populated if it is non-null and not an empty container.
function populated(value) {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') {
    return Object.values(value).some(v => v !== null && v !== undefined);
  }
  if (typeof value === 'string') return value.trim() !== '';
  return true;
}

function minRank(...rulings) {
  return TIER_ORDER[Math.min(...rulings.map(r => TIER_RANK[r]))];
}

function maxRank(...rulings) {
  return TIER_ORDER[Math.max(...rulings.map(r => TIER_RANK[r]))];
}

// Loose IGSN syntax check. An IGSN starts with IGSN and has a body.
function igsnOk(value) {
  if (typeof value !== 'string') return false;
  const s = value.trim();
  if (!s.toUpperCase().startsWith('IGSN')) return false;
  const body = s.slice(4).replace(/^-+/, '');
  return [...body].some(c => /[A-Za-z0-9]/.test(c));
}

// A name is a placeholder if empty, a generic default, or a bare date.
function isPlaceholder(name) {
  if (name === null || name === undefined) return true;
  const s = String(name).trim();
  if (s === '') return true;
  if (PLACEHOLDER.test(s)) return true;
  return BARE_DATE.test(s);
}

// Small-n rule: count >= ceil(num/den * n), in exact integer math.
function smallN(num, den, n) {
  return Math.floor((num * n + den - 1) / den);
}

// Yield the innermost coordinate points for a geometry type.
function iterPoints(coords, gtype) {
  if (gtype === 'Point') return [coords];
  if (gtype === 'LineString') return Array.from(coords);
  if (gtype === 'MultiLineString') return coords.flatMap(line => line);
  if (gtype === 'Polygon') return coords.flatMap(ring => ring);
  if (gtype === 'MultiPolygon') return coords.flatMap(poly => poly.flatMap(ring => ring));
  if (Array.isArray(coords) && coords.length >= 2 && !Array.isArray(coords[0])) {
    return [coords];
  }
  return [];
}

// Check that every coordinate in the geometry is a valid lon/lat pair.
function lonlatOk(geom) {
  if (!geom || typeof geom !== 'object' || Array.isArray(geom)) return false;
  const gtype = geom.type;
  const coords = geom.coordinates;
  if (!Array.isArray(coords) || coords.length === 0) return false;
  const points = iterPoints(coords, gtype);
  if (!points.length) return false;
  for (const pt of points) {
    if (!Array.isArray(pt) || pt.length < 2) return false;
    const lon = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
    if (!(lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90)) return false;
  }
  return true;
}

// --- engine ----------------------------------------------------------------

class FrontierRules {
  constructor(project) {
    // project is the raw StraboSpot project JSON (an object with .datasets).
    this.project = project;
    this.spotResults = {};
    this.spotById = {};
    this.datasetById = {};
    this.indexed = false;
  }

  // Build spot and dataset lookup tables for the whole project.
  index() {
    this.spotById = {};
    this.datasetById = {};
    const datasets = (this.project && this.project.datasets) || [];
    for (const ds of datasets) {
      if (ds.id !== null && ds.id !== undefined) this.datasetById[ds.id] = ds;
      const features = (ds.spots && ds.spots.features) || [];
      for (const feat of features) {
        const props = feat.properties || {};
        const sid = props.id;
        if (sid !== null && sid !== undefined) this.spotById[sid] = feat;
      }
    }
    this.indexed = true;
  }

  ensureIndexed() {
    if (!this.indexed) this.index();
  }

  // A spot here is a GeoJSON Feature: {geometry, properties, type}.
  // Helpers below read props.id / props.name / props / geometry directly.

  // Return the list of detected purpose ids for a spot.
  detectSpotPurposes(spot) {
    const props = spot.properties || {};
    const purposes = ['S0'];

    // S1 structural measurement.
    if (populated(props.orientation_data)) purposes.push('S1');

    // S2 bedding / way-up, subset of S1.
    if (purposes.includes('S1')) {
      let entries = props.orientation_data;
      if (entries && typeof entries === 'object' && !Array.isArray(entries)) entries = [entries];
      if (Array.isArray(entries)) {
        for (const e of entries) {
          if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
          if (populated(e.bedding_type) || e.feature_type === 'bedding') {
            purposes.push('S2');
            break;
          }
        }
      }
    }

    // S3 3D structure.
    if (populated(props._3d_structures)) purposes.push('S3');

    // S4 photo documentation.
    if (populated(props.images)) purposes.push('S4');

    // S5 image-basemap annotation.
    if (populated(props.image_basemap)) purposes.push('S5');

    // S6 sample collection.
    if (populated(props.samples)) purposes.push('S6');

    // S7 petrologic description.
    if (populated(props.pet)) purposes.push('S7');

    // S8 sedimentologic / strat section.
    if (populated(props.sed) || populated(props.strat_section_id)) purposes.push('S8');

    // S9 trace mapping.
    if (populated(props.trace)) purposes.push('S9');

    // S10 surface feature.
    if (populated(props.surface_feature)) purposes.push('S10');

    // S11 rock-unit assignment.
    if (populated(props.rock_unit)) purposes.push('S11');

    // S12 aggregation / nesting parent.
    if (populated(props.nesting)) purposes.push('S12');

    // S13 reconnaissance note, only when no other purpose is triggered.
    const hasOther = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11', 'S12']
      .some(p => purposes.includes(p));
    if (!hasOther && populated(props.notes)) purposes.push('S13');

    return purposes;
  }

  // Assess one spot. Returns a dict with ruling and findings.
  assessSpot(spot, dsId) {
    const props = spot.properties || {};
    const spotId = props.id !== undefined ? props.id : null;
    const purposes = this.detectSpotPurposes(spot);

    const purposeFindings = {};
    const purposeRichness = {};

    // S0 container baseline, always.
    purposeFindings.S0 = this.scoreS0(spot, spotId);
    purposeRichness.S0 = this.richnessS0(spot);

    // Other purposes. Only S1-S4 are implemented in this prototype.
    const scorers = { S1: 'scoreS1', S2: 'scoreS2', S3: 'scoreS3', S4: 'scoreS4' };
    const richers = { S1: 'richnessS1', S2: 'richnessS2', S3: 'richnessS3', S4: 'richnessS4' };
    for (const pid of purposes) {
      if (pid === 'S0') continue;
      const scorer = scorers[pid];
      const richer = richers[pid];
      purposeFindings[pid] = scorer ? this[scorer](spot) : [];
      purposeRichness[pid] = richer ? this[richer](spot) : { met: 0, defined: 0 };
    }

    // Compute purpose tiers.
    const purposeTiers = {};
    for (const pid of purposes) {
      purposeTiers[pid] = this.purposeTier(purposeFindings[pid], purposeRichness[pid]);
    }

    // Spot ruling is the min of all purpose tiers.
    let spotRuling = purposeTiers[purposes[0]];
    for (const pid of purposes) {
      if (TIER_RANK[purposeTiers[pid]] < TIER_RANK[spotRuling]) spotRuling = purposeTiers[pid];
    }

    // Critical origin from any purpose.
    const criticalOrigin = Object.values(purposeFindings)
      .some(findings => findings.some(f => f.severity === 'critical'));

    // All findings, flat.
    const allFindings = [];
    for (const pid of purposes) allFindings.push(...purposeFindings[pid]);

    // Empty check: purposes is a subset of {S0}.
    const empty = purposes.length === 1 && purposes[0] === 'S0';

    const result = {
      spot_id: spotId,
      ds_id: dsId,
      purposes,
      empty,
      ruling: spotRuling,
      critical_origin: criticalOrigin,
      purpose_tiers: purposeTiers,
      findings: allFindings,
    };
    this.spotResults[spotId] = result;
    return result;
  }

  // Compute the tier for one purpose from its findings and richness.
  purposeTier(findings, richness) {
    const criticals = findings.filter(f => f.severity === 'critical');
    const majors = findings.filter(f => f.severity === 'major');
    const minors = findings.filter(f => f.severity === 'minor');

    if (criticals.length) return 'low';
    if (majors.length) return 'good';

    // R = max(0, met - minors) / defined, compared in integer math.
    const metAdj = Math.max(0, richness.met - minors.length);
    const defined = richness.defined;

    if (defined === 0) return minors.length === 0 ? 'excellent' : 'great';
    if (minors.length === 0 && metAdj * 10 >= 8 * defined) return 'excellent';
    if (metAdj * 10 >= 5 * defined) return 'great';
    return 'good';
  }

  // --- S0 container baseline ---
  scoreS0(spot, spotId) {
    const findings = [];
    const props = spot.properties || {};

    // C0.1 id populated and unique.
    if (spotId === null || spotId === undefined) {
      findings.push(new Finding('C0.1', 'spot', 'completeness', 'critical',
        'Spot has no id', 'edit_in_app', ['id']));
    }

    // C0.2 date populated and parseable.
    if (!populated(props.date)) {
      findings.push(new Finding('C0.2', 'spot', 'completeness', 'major',
        'Spot has no parseable date', 'edit_in_app', ['date']));
    }

    // C0.3 geometry valid.
    const geom = spot.geometry;
    if (!geom || !populated(geom.coordinates)) {
      findings.push(new Finding('C0.3', 'spot', 'completeness', 'critical',
        'Spot has no valid geometry', 'edit_in_app', ['geometry']));
    }

    // C0.4 exactly one map context.
    const hasIbm = populated(props.image_basemap);
    const hasSsi = populated(props.strat_section_id);
    if (hasIbm && hasSsi) {
      findings.push(new Finding('C0.4', 'spot', 'completeness', 'major',
        'Both image_basemap and strat_section_id set', 'edit_in_app',
        ['image_basemap', 'strat_section_id']));
    }

    // C0.5 geo-map context, valid lon/lat.
    const isGeo = !hasIbm && !hasSsi;
    if (isGeo && !lonlatOk(geom)) {
      findings.push(new Finding('C0.5', 'spot', 'completeness', 'critical',
        'Coordinates outside valid lon/lat range', 'edit_in_app', ['geometry']));
    }

    // C0.6 at least one substantive block.
    const hasObservation = OBSERVATION_BLOCKS.some(k => populated(props[k]));
    if (!hasObservation) {
      findings.push(new Finding('C0.6', 'spot', 'completeness', 'major',
        'Spot has no observation block (empty)', 'requires_field_revisit', []));
    }

    return findings;
  }

  richnessS0(spot) {
    const props = spot.properties || {};
    const isGeo = !populated(props.image_basemap) && !populated(props.strat_section_id);
    const indicators = {
      name: [!isPlaceholder(props.name), true],
      time: [populated(props.time), true],
      gps: [populated(props.gps_accuracy), isGeo],
      notes: [populated(props.notes), true],
    };
    const defined = Object.keys(indicators).filter(k => indicators[k][1]);
    const met = defined.filter(k => indicators[k][0]).length;
    return { met, defined: defined.length };
  }

  // --- S1 structural measurement ---
  scoreS1(spot) {
    const findings = [];
    const props = spot.properties || {};
    let entries = props.orientation_data;
    if (entries && typeof entries === 'object' && !Array.isArray(entries)) entries = [entries];
    if (!Array.isArray(entries)) return findings;

    for (const pt of entries) {
      if (!pt || typeof pt !== 'object' || Array.isArray(pt)) continue;

      // C1.1 feature_type populated.
      if (!populated(pt.feature_type)) {
        findings.push(new Finding('C1.1', 'spot', 'completeness', 'major',
          'Orientation entry has no feature_type', 'edit_in_app', ['feature_type']));
      }

      // C1.2 strike and dip in range.
      const strike = pt.strike;
      const dip = pt.dip;
      if (strike !== null && strike !== undefined) {
        const s = Number(strike);
        if (!Number.isFinite(s) || !(s >= 0 && s < 360)) {
          findings.push(new Finding('C1.2', 'spot', 'completeness', 'major',
            'strike out of range [0,360)', 'edit_in_app', ['strike']));
        }
      }
      if (dip !== null && dip !== undefined) {
        const d = Number(dip);
        if (!Number.isFinite(d) || !(d >= 0 && d <= 90)) {
          findings.push(new Finding('C1.2', 'spot', 'completeness', 'major',
            'dip out of range [0,90]', 'edit_in_app', ['dip']));
        }
      }

      // C1.3 dip_direction consistency, right-hand rule.
      const dd = pt.dip_direction;
      if (strike !== null && strike !== undefined && dd !== null && dd !== undefined) {
        const s = Number(strike);
        const d = Number(dd);
        if (Number.isFinite(s) && Number.isFinite(d)) {
          const expected = (s + 90) % 360;
          const delta = Math.abs(((d - expected + 180) % 360) - 180);
          if (delta > 5) {
            findings.push(new Finding('C1.3', 'spot', 'completeness', 'major',
              'dip_direction inconsistent with strike', 'edit_in_app', ['dip_direction']));
          }
        }
      }

      // C1.4 quality populated.
      if (!populated(pt.quality)) {
        findings.push(new Finding('C1.4', 'spot', 'completeness', 'minor',
          'Orientation entry has no quality flag', 'edit_in_app', ['quality']));
      }
    }

    return findings;
  }

  richnessS1(spot) {
    const props = spot.properties || {};
    let entries = props.orientation_data || [];
    if (entries && typeof entries === 'object' && !Array.isArray(entries)) entries = [entries];
    if (!Array.isArray(entries)) entries = [];
    const n = entries.length;

    const types = new Set();
    let bothSd = false;
    for (const e of entries) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      if (populated(e.feature_type)) types.add(e.feature_type);
      if (populated(e.strike) && populated(e.dip_direction)) bothSd = true;
    }

    const indicators = {
      count: n >= 2,
      diversity: types.size >= 2,
      both_sd: bothSd,
      gps: populated(props.gps_accuracy),
    };
    const defined = Object.keys(indicators);
    const met = defined.filter(k => indicators[k]).length;
    return { met, defined: defined.length };
  }

  // --- S2 bedding / way-up ---
  scoreS2(spot) {
    const findings = [];
    const props = spot.properties || {};
    let entries = props.orientation_data || [];
    if (entries && typeof entries === 'object' && !Array.isArray(entries)) entries = [entries];
    if (!Array.isArray(entries)) return findings;

    for (const pt of entries) {
      if (!pt || typeof pt !== 'object' || Array.isArray(pt)) continue;
      if (pt.feature_type !== 'bedding' && !populated(pt.bedding_type)) continue;

      // C2.2 bedding_type populated.
      if (!populated(pt.bedding_type)) {
        findings.push(new Finding('C2.2', 'spot', 'completeness', 'major',
          'Bedding measurement has no bedding_type', 'requires_field_revisit', ['bedding_type']));
      }
      // C2.3 facing populated.
      if (!populated(pt.facing)) {
        findings.push(new Finding('C2.3', 'spot', 'completeness', 'major',
          'Bedding measurement has no facing (way-up)', 'requires_field_revisit', ['facing']));
      }
    }

    return findings;
  }

  richnessS2(spot) {
    const props = spot.properties || {};
    const sed = props.sed || {};
    const indicators = {
      sed_structures: populated(sed.structures),
      image: populated(props.images),
    };
    const defined = Object.keys(indicators);
    const met = defined.filter(k => indicators[k]).length;
    return { met, defined: defined.length };
  }

  // --- S3 3D structure characterization ---
  scoreS3(spot) {
    const findings = [];
    const props = spot.properties || {};
    let entries = props._3d_structures;
    if (entries && typeof entries === 'object' && !Array.isArray(entries)) entries = [entries];
    if (!Array.isArray(entries)) return findings;

    const hasOrientation = populated(props.orientation_data);
    const hasNesting = populated(props.nesting);

    for (const el of entries) {
      if (!el || typeof el !== 'object' || Array.isArray(el)) continue;

      // C3.1 each element has a populated type.
      if (!populated(el.type)) {
        findings.push(new Finding('C3.1', 'spot', 'completeness', 'major',
          '3D structure element has no type', 'edit_in_app', ['_3d_structures.type']));
      }
      // C3.2 each element has >=1 descriptive key beyond type.
      const descKeys = Object.keys(el).filter(k => k !== 'type' && populated(el[k]));
      if (!descKeys.length) {
        findings.push(new Finding('C3.2', 'spot', 'completeness', 'major',
          '3D structure element has no descriptive key', 'requires_field_revisit', ['_3d_structures']));
      }
      // C3.3 fold/fabric co-occurs with orientation or nesting.
      const t = el.type;
      if ((t === 'fold' || t === 'fabric') && !hasOrientation && !hasNesting) {
        findings.push(new Finding('C3.3', 'spot', 'completeness', 'minor',
          'Fold/fabric lacks co-occurring orientation or nesting', 'requires_field_revisit', ['orientation_data']));
      }
    }

    return findings;
  }

  richnessS3(spot) {
    const props = spot.properties || {};
    let entries = props._3d_structures || [];
    if (entries && typeof entries === 'object' && !Array.isArray(entries)) entries = [entries];
    if (!Array.isArray(entries)) entries = [];

    const types = new Set();
    for (const e of entries) {
      if (e && typeof e === 'object' && !Array.isArray(e) && populated(e.type)) types.add(e.type);
    }

    let orientation = props.orientation_data || [];
    if (orientation && typeof orientation === 'object' && !Array.isArray(orientation)) orientation = [orientation];
    if (!Array.isArray(orientation)) orientation = [];
    const featTypes = new Set();
    for (const e of orientation) {
      if (e && typeof e === 'object' && !Array.isArray(e) && populated(e.feature_type)) featTypes.add(e.feature_type);
    }

    const indicators = {
      multi_type: types.size >= 2,
      feat_diversity: featTypes.size >= 2,
      images: populated(props.images),
    };
    const defined = Object.keys(indicators);
    const met = defined.filter(k => indicators[k]).length;
    return { met, defined: defined.length };
  }

  // --- S4 photo documentation ---
  scoreS4(spot) {
    const findings = [];
    const props = spot.properties || {};
    let images = props.images;
    if (images && typeof images === 'object' && !Array.isArray(images)) images = [images];
    if (!Array.isArray(images)) return findings;

    for (const img of images) {
      if (!img || typeof img !== 'object' || Array.isArray(img)) continue;

      // C4.1 image_type populated.
      if (!populated(img.image_type)) {
        findings.push(new Finding('C4.1', 'spot', 'completeness', 'major',
          'Image has no image_type', 'edit_in_app', ['image_type']));
      }
      // C4.2 caption non-empty.
      if (!populated(img.caption)) {
        findings.push(new Finding('C4.2', 'spot', 'completeness', 'minor',
          'Image has no caption', 'edit_in_app', ['caption']));
      }
      // C4.3 micrograph requires scale info.
      if (img.image_type === 'micrograph' && !populated(img.scale)) {
        findings.push(new Finding('C4.3', 'spot', 'completeness', 'major',
          'Micrograph has no scale info', 'requires_field_revisit', ['scale']));
      }
    }

    return findings;
  }

  richnessS4(spot) {
    const props = spot.properties || {};
    let images = props.images || [];
    if (images && typeof images === 'object' && !Array.isArray(images)) images = [images];
    if (!Array.isArray(images)) images = [];
    const n = images.length;

    const hasScale = images.some(i => i && typeof i === 'object' && !Array.isArray(i) && populated(i.scale));
    const hasIbm = populated(props.image_basemap);

    const indicators = {
      scale: hasScale,
      count: n >= 2,
      ibm: hasIbm,
    };
    const defined = Object.keys(indicators);
    const met = defined.filter(k => indicators[k]).length;
    return { met, defined: defined.length };
  }
}

module.exports = {
  FrontierRules,
  Finding,
  TIER_ORDER,
  TIER_RANK,
  populated,
  minRank,
  maxRank,
  igsnOk,
  isPlaceholder,
  smallN,
  lonlatOk,
};
