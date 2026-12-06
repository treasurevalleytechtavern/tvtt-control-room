import { researchFields, publicResearchViews } from './research.mjs';

async function readRows(client, table, columns, order, signal, filters = []) {
  const size = 250;
  const rows = [];
  for (let start = 0; ; start += size) {
    let query = client.from(table).select(columns);
    for (const [key, value] of filters) query = query.eq(key, value);
    for (const key of order.split(',')) query = query.order(key);
    const { data, error } = await query.range(start, start + size - 1).abortSignal(signal);
    if (error) throw new Error(`Could not read ${table.replaceAll('_', ' ')} (${error.code || 'connection error'}).`);
    rows.push(...data);
    if (data.length < size) return rows;
  }
}

const publicOrder = { artists: 'artist_id', venues: 'venue_id', events: 'event_id,publication_id',
  promoters: 'promoter_id', genres: 'genre_id' };
const related = {
  artist_genres: ['artist_id', 'genre_id'], event_genres: ['event_id', 'genre_id'],
  event_artists: ['event_id', 'artist_id'], event_promoters: ['event_id', 'promoter_id'],
  ticket_links: ['event_id', 'url'],
};

export async function loadResearchRecords(client, type, scope, signal) {
  const fields = researchFields(type);
  const columns = new Set(['id', 'name', 'updated_at']);
  const relations = [];
  for (const { key } of fields) {
    if (Object.hasOwn(related, key)) relations.push(key);
    else if (key === 'logo') columns.add('logo_url');
    else if (key === 'profile_image') columns.add('profile_image_url');
    else columns.add(key);
  }
  const all = await Promise.all([
    readRows(client, type, [...columns].join(','), 'id', signal, scope && type !== 'genres' ? [['organization_id', scope]] : []),
    Promise.all(Object.entries(publicResearchViews(type)).map(async ([name, view]) =>
      [name, await readRows(client, view, '*', publicOrder[name], signal)])),
    Promise.all(relations.map(async key => [key, await readRows(client, key, related[key].join(','), related[key].join(','), signal)])),
  ]);
  const [rows, publicPairs, joins] = all;
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const [key, links] of joins) {
    const [parent, child] = related[key];
    for (const link of links) {
      const row = byId.get(link[parent]);
      if (row) (row[key] ||= []).push(link[child]);
    }
  }
  for (const row of rows) {
    row.logo = row.logo_url;
    row.profile_image = row.profile_image_url;
  }
  return { rows, published: Object.fromEntries(publicPairs) };
}

export async function listSharedResearch(client, signal, { archived = false } = {}) {
  const archiveField = 'snapshot->reviews->_workbench->>archivedAt';
  const query = client.from('control_room_research_latest')
    .select('assignment_id,revision,record_type,stage,saved_at,record_name:snapshot->targets->0->>name');
  const filtered = archived ? query.not(archiveField, 'is', null) : query.is(archiveField, null);
  const { data, error } = await filtered.order('saved_at', { ascending: false }).limit(50).abortSignal(signal);
  if (['42P01', 'PGRST205'].includes(error?.code)) return null;
  if (error) throw new Error('Could not load the shared research queue.');
  return data;
}

export async function openSharedResearch(client, id, signal) {
  const { data, error } = await client.from('control_room_research_latest')
    .select('revision,snapshot').eq('assignment_id', id).single().abortSignal(signal);
  if (error) throw new Error('Could not open this shared assignment.');
  return data;
}

export async function saveSharedResearch(client, assignment, revision, signal) {
  if (new Blob([JSON.stringify(assignment)]).size > 8 * 1024 * 1024) {
    throw new Error('This review and its history exceed the shared queue limit. Download a private copy or start a new assignment.');
  }
  const { error } = await client.rpc('save_control_room_research_revision', {
    target_assignment: assignment.packet.assignment_id, expected_revision: revision, snapshot_data: assignment,
  }).abortSignal(signal);
  if (error?.code === '40001') throw new Error('The shared assignment changed. Save a private copy of your review before opening the latest version.');
  if (error) throw new Error('Could not save shared research. Download a private copy to keep your work.');
}
