import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssignment, importResearchResults, validateResearchHistory } from '../research.mjs';

test('a festival can cite the lineup and each individual artist', () => {
  const a = createAssignment({ type: 'events', mode: 'identify', keys: ['event_artists'],
    limit: 1, lines: ['Festival'], rows: [], published: {} });
  const { assignment_id, version, records, fields } = a.packet;
  const finding = { status: 'found', value: [], sources: [] };
  const input = { assignment_id, version, format: 'tvtt-research-results', provider: 'test',
    records: [{ key: records[0].key, fields: { event_artists: finding } }] };
  const source = { url: 'https://example.org/lineup', title: 'Lineup', evidence: 'Billing', accessed_on: '2026-12-22' };
  finding.sources.push(source);
  for (let i = 1; i <= 105; i++) {
    finding.value.push({ name: 'Act ' + i, status: 'new_candidate' });
    finding.sources.push({ ...source, url: 'https://example.org/artist/' + i });
  }
  const { assignment } = importResearchResults(a, input);
  assert.equal(assignment.results.records[0].fields.event_artists.sources.length, 106);
  validateResearchHistory(assignment);
  assert.equal(importResearchResults(assignment, input).changedFields, 0);
  finding.sources = Array(fields.event_artists.max_sources + 1).fill(source);
  assert.throws(() => importResearchResults(a, input), /121 sources.*120/);
});
