import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareSeriesCancellation, newEventDraft, serializeEventDraft, validateEventDraft } from '../event-draft.mjs';
import { saveEventWorkspace } from '../core.mjs';

const show = { name: 'Open mic', event_date: '2030-01-31', slug: 'open-mic' };
const snapshot = { event: show, series: { frequency: 'monthly', until: '2030-05-31', scheduled: show.event_date } };

test('regular events use the existing save path and recurring events require a date', async () => {
  const draft = newEventDraft(null);
  Object.assign(draft.event, show);
  const calls = [];
  const client = { rpc: async name => { calls.push(name); return { data: 'id' }; } };
  const save = () => saveEventWorkspace(client, 'id', null, 'request', serializeEventDraft(draft, null, []));
  await save();
  draft.frequency = 'weekly';
  await save();
  assert.deepEqual(calls, ['save_event_workspace', 'save_recurring_event']);
  draft.seriesUntil = '2030-01-30';
  assert.equal(validateEventDraft(draft, null)[0], 'details');
  draft.seriesUntil = null;
  assert.equal(serializeEventDraft(draft, null, []).recurrence.until, null);
  draft.event.event_date = null;
  assert.equal(validateEventDraft(draft, null)[0], 'details');
});

test('cancelling defaults to one occurrence and does not carry an unsaved series end', () => {
  const draft = newEventDraft(snapshot);
  draft.event.status = 'cancelled';
  draft.seriesUntil = null;
  const payload = serializeEventDraft(draft, snapshot, []);
  assert.deepEqual(payload.event, { status: 'cancelled' });
  assert.deepEqual(payload.recurrence, { frequency: 'monthly', scope: 'one', until: '2030-05-31' });
  for (const scope of ['future', 'all']) {
    draft.seriesScope = scope;
    draft.frequency = 'biweekly';
    assert.deepEqual(serializeEventDraft(draft, snapshot, []).recurrence, { frequency: 'biweekly', scope, until: null });
  }
});

test('explicit series cancellation works even from a previously cancelled occurrence', () => {
  const cancelled = { ...snapshot, event: { ...show, status: 'cancelled' } };
  const draft = newEventDraft(cancelled);
  draft.seriesScope = 'all';
  assert.equal(serializeEventDraft(draft, cancelled, []).event.status, undefined);
  prepareSeriesCancellation(draft, cancelled);
  const payload = serializeEventDraft(draft, cancelled, []);
  assert.deepEqual(payload.event, { status: 'cancelled' });
  assert.deepEqual(payload.recurrence, { frequency: 'monthly', scope: 'all', until: '2030-05-31' });
  draft.seriesScope = 'one';
  assert.equal(serializeEventDraft(draft, cancelled, []).event.status, undefined);
  assert.throws(() => prepareSeriesCancellation(draft, { event: show }), /current series/);
});
