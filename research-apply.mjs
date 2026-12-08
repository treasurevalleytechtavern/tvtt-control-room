import { readEventWorkspaceSnapshot, saveCoreRecord, saveEventWorkspace } from './core.mjs';
import { eventSlug, newEventDraft, rowKeys, serializeEventDraft, validateEventDraft } from './event-draft.mjs';
import { youtubePlayer } from './profile-template.mjs';
import { approvedResearch, cleanResearchUrl, isMissing, researchApplications, researchArchivedAt, unresolvedLineupNames } from './research.mjs';

const eventLinks = {
  event_artists: ['lineup', 'artist_id'], event_promoters: ['promoters', 'promoter_id'],
  event_genres: ['genres', 'genre_id'], ticket_links: ['tickets', 'url'],
};
const normalizeTime = value => typeof value === 'string' && /^\d\d:\d\d:00(?:\.0+)?$/.test(value) ? value.slice(0, 5) : value;
const same = (key, left, right) => Object.is(key.endsWith('_time') ? normalizeTime(left) : left,
  key.endsWith('_time') ? normalizeTime(right) : right) || isMissing(left) && isMissing(right);

export function researchApplyPlan(assignment) {
  if (!assignment || researchArchivedAt(assignment)) return [];
  const applications = researchApplications(assignment);
  return assignment.targets.map(target => approvedResearch(assignment, target.key))
    .filter(({ target, values, relationships }) => {
      const prior = applications[target.key];
      return Object.entries(values).some(([key, value]) => !prior || !same(key, prior.values?.[key], value))
        || Object.entries(relationships).some(([key, ids]) => ids.some(id => !prior?.relationships?.[key]?.includes(id)));
    });
}

async function stableId(...parts) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts))));
  digest[6] = (digest[6] & 0x0f) | 0x80;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = [...digest.slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

async function check(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

function scalarChanges(item, current, prior, type) {
  const changes = {};
  for (const [key, value] of Object.entries(item.values)) {
    if (same(key, current?.[key], value)) continue;
    const baseline = prior?.values?.[key] ?? item.target.baseline[key];
    if (current && !same(key, current[key], baseline)) {
      throw new Error(`The existing ${key.replaceAll('_', ' ')} changed after review began. Check the current Core record.`);
    }
    changes[key] = value;
  }
  if (type === 'artists' && changes.youtube_video_url && !youtubePlayer(changes.youtube_video_url)) {
    throw new Error('The featured YouTube URL must point to a video or playlist.');
  }
  return changes;
}

async function ensureNewRecord(client, table, name, slug, date, signal) {
  if (!slug) throw new Error('This name needs a valid URL slug before a record can be created.');
  const nameFilter = name.replace(/[\\%_*]/g, char => '\\' + char);
  let matches = client.from(table).select('id').ilike('name', nameFilter);
  if (table === 'events' && date) matches = matches.eq('event_date', date);
  const [bySlug, byName] = await Promise.all([
    check(client.from(table).select('id').eq('slug', slug).limit(1).abortSignal(signal)),
    check(matches.limit(1).abortSignal(signal)),
  ]);
  if (bySlug.length || byName.length) throw new Error('A Core record with this name or URL slug already exists. Check it before creating a duplicate.');
}

async function ensureGenreParent(client, genre, parent, signal) {
  const visited = new Set([genre]);
  let id = parent;
  while (id) {
    if (visited.has(id)) throw new Error('The proposed parent would create a genre cycle.');
    visited.add(id);
    const row = await check(client.from('genres').select('parent_genre_id').eq('id', id).abortSignal(signal).maybeSingle());
    if (!row) throw new Error('The proposed parent genre is no longer available.');
    id = row.parent_genre_id;
  }
}

function addedLinks(target, field, approved, current, prior, getKey = value => value) {
  const present = new Set(current.map(getKey));
  const original = [...(target.baseline[field] || []), ...(prior?.relationships?.[field] || [])];
  if (original.some(value => !present.has(getKey(value)))) {
    throw new Error(`Existing ${field.replaceAll('_', ' ')} changed after review began. Check the current links.`);
  }
  return approved.filter(value => !present.has(getKey(value)));
}

async function applyRegistry(client, type, item, id, prior, scope, signal) {
  const columns = [...new Set(['id', 'updated_at', ...Object.keys(item.values)])].join(',');
  const current = await check(client.from(type).select(columns).eq('id', id).abortSignal(signal).maybeSingle());
  if (!current && (item.target.id || prior?.id)) throw new Error('The Core record is no longer available.');
  const changes = scalarChanges(item, current, prior, type);
  if (changes.parent_genre_id) await ensureGenreParent(client, id, changes.parent_genre_id, signal);
  const genres = item.relationships.artist_genres || [];
  const existing = current && genres.length
    ? await check(client.from('artist_genres').select('genre_id').eq('artist_id', id).abortSignal(signal)) : [];
  const additions = genres.length ? addedLinks(item.target, 'artist_genres', genres, (existing || []).map(row => row.genre_id), prior) : [];
  const name = item.values.name || item.target.name;
  if (!current) {
    const slug = eventSlug(name);
    await ensureNewRecord(client, type, name, slug, null, signal);
    await saveCoreRecord(client, type, { ...changes, id, name, slug,
      ...(type !== 'genres' && { directory_status: 'unlisted', ...(scope && { organization_id: scope }) }),
    }, { signal });
  } else if (Object.keys(changes).length) {
    if (!current.updated_at) throw new Error('TVTT Core could not verify this record’s current revision.');
    await saveCoreRecord(client, type, changes, { original: current, signal });
  }
  if (additions.length) {
    try {
      await check(client.from('artist_genres').upsert(additions.map(genre_id => ({ artist_id: id, genre_id })),
        { onConflict: 'artist_id,genre_id', ignoreDuplicates: true }).abortSignal(signal));
    } catch (error) {
      if (!current || Object.keys(changes).length) {
        return { status: 'partial', message: `Record saved. Genre links still need attention. ${applyError(error)}`, relationships: {} };
      }
      throw error;
    }
  }
  return { status: !current ? 'created' : Object.keys(changes).length || additions.length ? 'updated' : 'already-applied' };
}

async function applyEvent(client, item, id, prior, scope, signal) {
  const snapshot = await check(readEventWorkspaceSnapshot(client, id, signal));
  if (!snapshot && (item.target.id || prior?.id)) throw new Error('The event is no longer available.');
  const changes = scalarChanges(item, snapshot?.event, prior, 'events');
  const draft = newEventDraft(snapshot, scope);
  if (!snapshot) {
    draft.event.name = item.values.name || item.target.name;
    const slug = eventSlug([draft.event.name, changes.event_date].filter(Boolean).join(' '));
    await ensureNewRecord(client, 'events', draft.event.name, slug, changes.event_date, signal);
  }
  Object.assign(draft.event, changes);
  draft.matchWebsites = false;
  for (const [field, approved] of Object.entries(item.relationships)) {
    const [section, key] = eventLinks[field];
    const links = draft[section].map(row => row[key]);
    const additions = addedLinks(item.target, field, approved, links, prior,
      section === 'tickets' ? value => cleanResearchUrl(value) || value : undefined);
    for (const value of additions) {
      if (section === 'lineup') draft.lineup.push({ artist_id: value, role: 'performer', appearance_status: 'pending',
        billing_order: Math.max(0, ...draft.lineup.map(row => row.billing_order || 0)) + 1 });
      else if (section === 'promoters') draft.promoters.push({ promoter_id: value, role: 'promoter' });
      else if (section === 'tickets') draft.tickets.push({ id: await stableId(id, value), url: value,
        ticket_type: 'general', status: 'unknown', is_public: false, is_primary: false });
      else draft[section].push({ [rowKeys[section]]: value });
    }
  }
  const problem = validateEventDraft(draft, snapshot);
  if (problem) throw new Error(problem[1]);
  const payload = serializeEventDraft(draft, snapshot, []);
  if (!Object.keys(payload.event).length && Object.keys(payload).length === 2) return { status: 'already-applied' };
  const requestId = await stableId(id, snapshot?.revision || null, payload);
  signal.throwIfAborted();
  await saveEventWorkspace(client, id, snapshot?.revision || null, requestId, payload);
  return { status: snapshot ? 'updated' : 'created' };
}

function applyError(error) {
  return ({
    '23505': 'A matching record or link already exists.',
    '23503': 'A related record is no longer available.',
    '23514': 'TVTT Core rejected this field combination.',
    '42501': 'TVTT Core denied permission.',
    'PGRST202': 'The transactional event save is unavailable.',
  })[error?.code] || error?.message || 'The save could not be confirmed.';
}

export async function applyApprovedResearch(client, assignment, plan, { signal, onProgress }) {
  const type = assignment.packet.record_type;
  const applications = researchApplications(assignment);
  const entries = [];
  const receipts = {};
  for (const { target } of plan) {
    if (signal.aborted) break;
    const prior = applications[target.key];
    let id;
    try {
      const item = approvedResearch(assignment, target.key, { validate: true });
      const unresolved = type === 'events' ? unresolvedLineupNames(assignment, target.key) : [];
      if (unresolved.length) throw new Error(`Resolve the lineup before saving: ${unresolved.join(', ')}.`);
      id = target.id || prior?.id || await stableId(assignment.packet.assignment_id, type, target.key);
      const result = type === 'events' ? await applyEvent(client, item, id, prior, assignment.scope, signal)
        : await applyRegistry(client, type, item, id, prior, assignment.scope, signal);
      const initial = !target.id && !prior ? { ...(type === 'events' && newEventDraft(null).event), name: target.name } : {};
      receipts[target.key] = { id, values: { ...initial, ...prior?.values, ...item.values },
        relationships: { ...prior?.relationships, ...(result.relationships || item.relationships) },
        appliedAt: new Date().toISOString() };
      entries.push({ key: target.key, name: target.name, id, ...result });
    } catch (error) {
      entries.push({ key: target.key, name: target.name, id: target.id || prior?.id, status: 'blocked', message: applyError(error) });
    }
    onProgress?.(entries.length);
  }
  return { entries, receipts };
}
