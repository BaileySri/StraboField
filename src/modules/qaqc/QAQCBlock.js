import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';

import {useDispatch, useSelector} from 'react-redux';

import QAQCAdvice from './QAQCAdvice';
import QAQCAdviceButton from './QAQCAdviceButton';
import {
  FIXABILITY_LABELS,
  resolveQAQC,
  rulingColor,
  rulingLabel,
  SEVERITY_COLORS,
  SEVERITY_LABELS,
} from './qaqcParse';
import {updatedProject} from '../project/projects.slice';

// A compact QAQC card that works at the spot, dataset, and project level.
// The structured block lives in the project-level qaqc container, so every
// scope reads state.project.project.qaac. A per-spot legacy block on the
// spot's own properties is honored as a fallback for old data.
//
// The detail (blocked banner, findings, advice) can be collapsed. At the
// dataset and project scopes the card starts collapsed so a long block only
// shows its status tag until tapped.
const QAQCBlock = ({scope, id, title, defaultOpen = null}) => {
  /* Data Hooks */

  const dispatch = useDispatch();
  const projectQAQC = useSelector(state => state.project.project?.qaqc) || {};
  const legacySpotQAQC = useSelector(state => state.spot.selectedSpot?.properties?.qaqc);

  /* Derived Variables */

  let block;
  if (scope === 'spot') block = projectQAQC.spots?.[id] || legacySpotQAQC;
  else if (scope === 'dataset') block = projectQAQC.datasets?.[id];
  else if (scope === 'project') block = projectQAQC.project;

  // Advice is stored under qaqc.spots[id].advice (or qaqc.datasets[id].advice, or qaqc.project.advice)
  const qaqcScope = scope === 'spot' ? 'spots' : scope === 'dataset' ? 'datasets' : 'project';
  const advice = scope === 'project'
    ? projectQAQC[qaqcScope]?.advice
    : projectQAQC[qaqcScope]?.[id]?.advice;

  const qaqc = resolveQAQC(block);
  const display = qaqc.display;

  const [open, setOpen] = useState(
    defaultOpen !== null ? defaultOpen : scope === 'spot');

  if (!qaqc.present) return null;

  const tierLabel = display?.tier_label || rulingLabel(qaqc.ruling);
  const score = display?.score;
  const blocked = display?.blocked;

  return (
    <View style={styles.card}>
      <Pressable
        accessibilityLabel={open ? 'Collapse QAQC details' : 'Expand QAQC details'}
        accessibilityRole='button'
        onPress={() => setOpen(o => !o)}
        style={styles.top}
      >
        <View style={[styles.badge, {backgroundColor: rulingColor(qaqc.ruling)}]}>
          <Text style={styles.badgeText}>{tierLabel}</Text>
        </View>
        <Text style={styles.title}>{title || scope}</Text>
        {score !== null && score !== undefined ? (
          <Text style={styles.score}>{score}</Text>
        ) : null}
        {scope !== 'spot' ? (
          <Text style={styles.caret}>{open ? '▾' : '▸'}</Text>
        ) : null}
      </Pressable>

      {display?.tooltip ? <Text style={styles.tooltip}>{display.tooltip}</Text> : null}

      {/* Spot completeness summary, dataset scope only. Kept outside the
          toggle so the numbers show while the card is collapsed. */}
      {scope === 'dataset' && qaqc.completeness ? (
        <View style={styles.stats}>
          <Text style={styles.statText}>
            {`total ${qaqc.completeness.total}`}
            {`  ·  incomplete ${qaqc.completeness.incomplete}`}
            {`  ·  good ${qaqc.completeness.good}`}
            {`  ·  great ${qaqc.completeness.great}`}
            {`  ·  excellent ${qaqc.completeness.excellent}`}
          </Text>
          {qaqc.completeness.completeness_score !== undefined ? (
            <Text style={styles.statText}>
              {`complete ${(qaqc.completeness.prop_complete * 100).toFixed(1)}%`
                + `  ·  completeness score ${qaqc.completeness.completeness_score.toFixed(1)}`}
            </Text>
          ) : null}
        </View>
      ) : null}

      {blocked ? (
        <View style={styles.blocked}>
          <Text style={styles.blockedTitle}>BLOCKED</Text>
          {display?.path && display.path.length > 1 ? (
            <View style={styles.blockedPath}>
              {display.path.slice(1).map((seg, i) => (
                <Text key={i} style={styles.blockedPathItem}>• {seg}</Text>
              ))}
            </View>
          ) : null}
          {/* Show what is blocking this record when the block points
              upstream at child records instead of a finding here. */}
          {qaqc.criticalOrigins.length > 0 ? (
            <View style={styles.origins}>
              <Text style={styles.originsTitle}>Origin of the block:</Text>
              {qaqc.criticalOrigins.map(origin => (
                <Text key={origin.id} style={styles.originItem}>
                  • {origin.name || `ID ${origin.id}`}
                  {origin.spot_origins && origin.spot_origins.length > 0
                    ? ` — spots ${(origin.spot_origins.map(
                        s => s.name || `ID ${s.id}`)).join(', ')}`
                    : ''}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {open ? (
        <>
          {/* Findings grouped by purpose, same shape as the full QAQC screen */}
          {qaqc.findingsByPurpose.length > 0 ? (
            <View style={styles.findings}>
              {qaqc.findingsByPurpose.map(group => (
                <View key={group.key} style={styles.group}>
                  <Text style={styles.groupLabel}>{group.label}</Text>
                  {group.findings.map(f => (
                    <View key={f.rule_id} style={styles.finding}>
                      <View style={styles.badges}>
                        <View style={[styles.sevBadge, {backgroundColor: SEVERITY_COLORS[f.severity] || '#888'}]}>
                          <Text style={styles.sevBadgeText}>{SEVERITY_LABELS[f.severity] || f.severity}</Text>
                        </View>
                        <Text style={styles.fixLabel}>{FIXABILITY_LABELS[f.fixability] || f.fixability}</Text>
                      </View>
                      <Text numberOfLines={2} style={styles.findingText}>{f.message}</Text>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          ) : qaqc.ruling ? (
            <Text style={styles.clean}>No issues found.</Text>
          ) : (
            <Text style={styles.clean}>No QAQC result for this scope yet.</Text>
          )}

          {/* On-demand AI advice for this single object (spot, dataset, or project) */}
          <QAQCAdviceButton
            advice={advice}
            id={id}
            onGenerated={(newAdvice) => {
              // Merge into the block already shown for this object. For spots the
              // block may still live on the spot properties, so writing a fresh
              // empty block here would shadow it and drop the findings.
              const updated = JSON.parse(JSON.stringify(projectQAQC));
              if (scope === 'project') {
                if (!updated.project) updated.project = {};
                updated.project.advice = newAdvice;
              }
              else {
                if (!updated[qaqcScope]) updated[qaqcScope] = {};
                const existing = updated[qaqcScope][id]
                  || (scope === 'spot' ? legacySpotQAQC : null)
                  || {};
                updated[qaqcScope][id] = JSON.parse(JSON.stringify({...existing, advice: newAdvice}));
              }
              dispatch(updatedProject({field: 'qaqc', value: updated}));
            }}
            scope={scope}
          />
          <QAQCAdvice advice={advice} />
        </>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  badge: {
    borderRadius: 4,
    marginRight: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  badgeText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '700',
  },
  badges: {
    alignItems: 'center',
    flexDirection: 'row',
    marginBottom: 2,
  },
  blocked: {
    backgroundColor: '#fdecea',
    borderColor: '#c0392b',
    borderRadius: 6,
    borderWidth: 1,
    marginBottom: 6,
    padding: 6,
  },
  blockedPath: {
    marginTop: 4,
  },
  blockedPathItem: {
    color: '#7b241c',
    fontSize: 11,
  },
  blockedTitle: {
    color: '#c0392b',
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 2,
  },
  card: {
    backgroundColor: '#ffffff',
    borderColor: '#dddddd',
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 8,
    marginHorizontal: 10,
    padding: 10,
  },
  caret: {
    color: '#888888',
    fontSize: 14,
    marginLeft: 6,
  },
  clean: {
    color: '#2e8b57',
    fontSize: 12,
  },
  finding: {
    marginBottom: 4,
  },
  findingText: {
    color: '#333333',
    fontSize: 12,
  },
  findings: {
    marginTop: 6,
  },
  fixLabel: {
    color: '#888888',
    fontSize: 10,
  },
  group: {
    marginBottom: 6,
  },
  groupLabel: {
    color: '#2471a3',
    fontSize: 12,
    fontWeight: '500',
  },
  originItem: {
    color: '#7b241c',
    fontSize: 12,
    marginTop: 2,
  },
  origins: {
    marginTop: 4,
  },
  originsTitle: {
    color: '#7b241c',
    fontSize: 11,
    fontWeight: '700',
  },
  score: {
    color: '#333333',
    fontSize: 14,
    fontWeight: '700',
    marginLeft: 'auto',
  },
  sevBadge: {
    borderRadius: 4,
    marginRight: 6,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  sevBadgeText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '700',
  },
  statText: {
    color: '#555555',
    fontSize: 11,
  },
  stats: {
    backgroundColor: '#f4f6f7',
    borderRadius: 4,
    marginBottom: 6,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  title: {
    color: '#333333',
    fontSize: 13,
    fontWeight: '500',
  },
  tooltip: {
    color: '#555555',
    fontSize: 11,
    marginBottom: 4,
  },
  top: {
    alignItems: 'center',
    flexDirection: 'row',
    marginBottom: 4,
  },
});

export default QAQCBlock;
