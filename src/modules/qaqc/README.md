# frontierEngine.js prototype

A JavaScript port of the frontier-rules QAQC engine (the Python
`strabo-qaqc/frontier-rules/frontier_rules.py`), intended to eventually run
inside StraboField so static QAQC checks can be evaluated locally against the
project JSON without a round trip to `api.php`.

## Scope

This is a **working slice, not a complete port**. It implements the
spot-level rules for purposes S0-S4 (container baseline, structural
measurement, bedding/way-up, 3D structure, photo documentation) plus the
shared tier computation. The full Python engine covers S0-S13 at the spot
level and D0-D8 / P0-P7 at the dataset and project levels; those are not
ported here yet.

## Files

- `frontierEngine.js` - the engine. CommonJS so it runs under plain `node`
  for the offline harness. The React Native bundler handles ESM/CJS interop
  when it is later wired into the app.
- `parity_harness.js` - offline parity check against the Python engine.

## Parity harness

1. Generate the Python ground truth:

   ```sh
   cd strabo-qaqc
   PYTHONPATH=$PWD:$PWD/frontier-rules \
     python frontier-rules/emit_parity.py example_jsons/temple_canyon.json \
     > /tmp/parity_python.json
   ```

2. Run the harness:

   ```sh
   cd StraboField
   node src/modules/qaqc/parity_harness.js \
     ../strabo-qaqc/example_jsons/temple_canyon.json /tmp/parity_python.json
   ```

It compares, per spot, the per-purpose tier and the finding set (by
`rule_id`, `severity`, `fixability`) for the S0-S4 slice. It exits non-zero
and prints a diff report on any disagreement.

Current status: **0 disagreements across all 167 spots** on the S0-S4 slice.

## Bug found by the harness

The harness surfaced a real bug in the Python engine: `_richness_s1` through
`_richness_s13` summed over `indicators.values()`, but each value is a
`(ok, applicable)` tuple, which is always truthy. So `met` always equalled
`defined`, and richness never penalized missing indicators for those
purposes. The fix (matching the D/P-level functions and the intended
semantics) is:

```python
met = sum(1 for ok, app in indicators.values() if app and ok)
```

After the fix, S1 tiers on the example project moved from
`{great:48, good:10, excellent:3}` to `{good:61}` - the conservative
direction the richness score is meant to produce.

## What is not done

- S5-S13 spot scorers and richness.
- D0-D8 dataset scorers and richness.
- P0-P7 project scorers and richness.
- Integration into the React Native app (Redux hook, UI).
- A React Native test (Jest) - the harness is plain Node.
