/**
 * parity_harness.js
 *
 * Offline parity check between the JS frontier-rules port (frontierEngine.js)
 * and the Python engine (strabo-qaqc/frontier-rules/emit_parity.py).
 *
 * HOW TO RUN
 *   1. Generate the Python ground truth:
 *        cd strabo-qaqc
 *        PYTHONPATH=... python frontier-rules/emit_parity.py \
 *            example_jsons/temple_canyon.json > /tmp/parity_python.json
 *   2. Run the harness:
 *        node src/modules/qaqc/parity_harness.js <project.json> <python_truth.json>
 *
 * The harness compares, for every spot, the per-purpose tier and the set of
 * findings (by rule_id, severity, fixability) for the S0-S4 slice that the JS
 * port implements. It prints a per-spot diff report and a summary, and exits
 * non-zero if any spot disagrees.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { FrontierRules } = require('./frontierEngine');

// Purposes the JS port implements. Must match the Python emitter's SLICE.
const SLICE = ['S0', 'S1', 'S2', 'S3', 'S4'];

function purposeOfRuleId(ruleId) {
  if (!ruleId || !ruleId.startsWith('C')) return null;
  const rest = ruleId.slice(1);
  const dot = rest.indexOf('.');
  if (dot < 0) return null;
  const num = rest.slice(0, dot);
  if (!/^\d+$/.test(num)) return null;
  return 'S' + num;
}

function main() {
  const [, , projectPath, truthPath] = process.argv;
  if (!projectPath || !truthPath) {
    console.error('usage: node parity_harness.js <project.json> <python_truth.json>');
    process.exit(2);
  }

  const project = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  const truth = JSON.parse(fs.readFileSync(truthPath, 'utf8'));

  const engine = new FrontierRules(project);
  engine.ensureIndexed();

  // Run the JS engine over every spot in the project.
  const jsSpots = {};
  const datasets = project.datasets || [];
  for (const ds of datasets) {
    const dsId = ds.id;
    const features = (ds.spots && ds.spots.features) || [];
    for (const feat of features) {
      const props = feat.properties || {};
      const sid = props.id;
      if (sid === null || sid === undefined) continue;
      const result = engine.assessSpot(feat, dsId);
      // Reduce to the same shape the emitter produces.
      const tiers = {};
      for (const p of SLICE) if (result.purpose_tiers[p]) tiers[p] = result.purpose_tiers[p];
      const findingsByPurpose = {};
      for (const p of SLICE) findingsByPurpose[p] = [];
      for (const f of result.findings) {
        const p = purposeOfRuleId(f.rule_id);
        if (findingsByPurpose[p]) {
          findingsByPurpose[p].push({
            rule_id: f.rule_id,
            severity: f.severity,
            fixability: f.fixability,
          });
        }
      }
      jsSpots[String(sid)] = {
        spot_id: sid,
        ds_id: dsId,
        purposes: result.purposes,
        empty: result.empty,
        critical_origin: result.critical_origin,
        purpose_tiers: tiers,
        findings_by_purpose: findingsByPurpose,
      };
    }
  }

  // Compare against the Python ground truth.
  const diffs = [];
  const truthSpots = truth.spots || {};
  const allIds = new Set([...Object.keys(truthSpots), ...Object.keys(jsSpots)]);

  for (const id of allIds) {
    const t = truthSpots[id];
    const j = jsSpots[id];

    if (!t) { diffs.push({ id, kind: 'missing_in_python', js: j }); continue; }
    if (!j) { diffs.push({ id, kind: 'missing_in_js', py: t }); continue; }

    const spotDiffs = [];

    // Purposes.
    if (JSON.stringify(j.purposes) !== JSON.stringify(t.purposes)) {
      spotDiffs.push({ field: 'purposes', js: j.purposes, py: t.purposes });
    }
    // Empty.
    if (j.empty !== t.empty) spotDiffs.push({ field: 'empty', js: j.empty, py: t.empty });
    // Critical origin.
    if (j.critical_origin !== t.critical_origin) {
      spotDiffs.push({ field: 'critical_origin', js: j.critical_origin, py: t.critical_origin });
    }
    // Purpose tiers.
    for (const p of SLICE) {
      const jt = j.purpose_tiers[p];
      const pt = t.purpose_tiers[p];
      if (jt !== pt) spotDiffs.push({ field: `purpose_tiers.${p}`, js: jt, py: pt });
    }
    // Findings by purpose.
    for (const p of SLICE) {
      const jf = (j.findings_by_purpose[p] || []).map(f => `${f.rule_id}:${f.severity}:${f.fixability}`).sort();
      const pf = (t.findings_by_purpose[p] || []).map(f => `${f.rule_id}:${f.severity}:${f.fixability}`).sort();
      if (JSON.stringify(jf) !== JSON.stringify(pf)) {
        spotDiffs.push({ field: `findings.${p}`, js: jf, py: pf });
      }
    }

    if (spotDiffs.length) diffs.push({ id, spotDiffs });
  }

  // Report.
  const total = allIds.size;
  const nDiff = diffs.length;
  console.log(`Spots compared: ${total}`);
  console.log(`Disagreements:  ${nDiff}`);
  if (nDiff === 0) {
    console.log('PARITY OK: JS engine matches Python engine on the S0-S4 slice.');
    process.exit(0);
  }

  console.log('\n--- first 20 diffs ---');
  for (const d of diffs.slice(0, 20)) {
    if (d.kind) {
      console.log(`[${d.id}] ${d.kind}`);
    } else {
      console.log(`[spot ${d.id}]`);
      for (const s of d.spotDiffs) {
        console.log(`  ${s.field}: js=${JSON.stringify(s.js)} py=${JSON.stringify(s.py)}`);
      }
    }
  }
  process.exit(1);
}

main();
