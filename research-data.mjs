import { artistGenreGaps, researchFields, publicResearchViews } from './research.mjs';
import { saveCoreRecord } from './core.mjs';
import { eventSlug } from './event-draft.mjs';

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
    if (['genre_classification', 'genre_metadata'].includes(key)) continue;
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

const genreComplete = genre => Boolean(genre?.description?.trim() && (genre.parent_genre_id || genre.is_root));
const readGenreCatalog = (client, signal) => readRows(client, 'genres', '*', 'id', signal);

function genresNamed(catalog, name) {
  if (!name) return [];
  const slug = eventSlug(name);
  return catalog.filter(genre => genre.slug === slug || eventSlug(genre.name) === slug);
}

export function findGenre(catalog, name) {
  const matches = genresNamed(catalog, name);
  return matches.length === 1 ? matches[0] : null;
}

export async function readGenreReview(client, signal, artistId) {
  const [catalog, links, artist] = await Promise.all([
    readGenreCatalog(client, signal),
    artistId ? readRows(client, 'artist_genres', 'genre_id,is_primary', 'genre_id', signal, [['artist_id', artistId]]) : [],
    artistId ? readRows(client, 'artists', 'id,name', 'id', signal, [['id', artistId]]) : [],
  ]);
  return { catalog, links, artist: artist[0] || null, saveAvailable: catalog.some(row => Object.hasOwn(row, 'is_root')) };
}

export async function saveParentGenre(client, { name, description, parent_genre_id, is_root }, signal) {
  const slug = eventSlug(name);
  if (!slug || !description || typeof is_root !== 'boolean' || Boolean(parent_genre_id) === is_root) {
    throw new Error('Enter a parent name and description, then choose its parent or confirm it is a root.');
  }
  const catalog = await readGenreCatalog(client, signal);
  const existing = genresNamed(catalog, name);
  if (existing.length > 1) throw new Error('Several Core genres match this name. Choose the correct record from the parent list.');
  if (existing.length) return { catalog, genre: existing[0], created: false };
  if (parent_genre_id && !catalog.some(genre => genre.id === parent_genre_id)) {
    throw new Error('The selected parent is no longer available. Refresh genre matches and try again.');
  }
  let genre;
  try {
    genre = await saveCoreRecord(client, 'genres', { name, slug, description, parent_genre_id, is_root }, {
      columns: 'id,name,slug,description,parent_genre_id,is_root,updated_at', signal,
    });
  } catch (error) {
    if (error.code !== '23505') throw error;
    const latest = await readGenreCatalog(client, signal);
    const match = findGenre(latest, name);
    if (!match) throw error;
    return { catalog: latest, genre: match, created: false };
  }
  try {
    return { catalog: await readGenreCatalog(client, signal), genre, created: true };
  } catch (error) {
    if (signal.aborted) throw error;
    // The insert returned the canonical row. It can be selected even if this refresh is interrupted.
    return { catalog: [...catalog, genre], genre, created: true };
  }
}

export async function createResearchEventRecord(client, table, { name, artist_type, city, region, address_line_1 }, signal) {
  const venue = table === 'venues';
  const slug = eventSlug(name);
  if (!slug) throw new Error(`Enter a ${venue ? 'venue' : 'performer'} name that can be used to create a Core record.`);
  const columns = `id,name,slug,city,region,${venue ? 'address_line_1' : 'artist_type'}`;
  const findMatches = async () => (await readRows(client, table, columns, 'id', signal))
    .filter(row => row.slug === slug || eventSlug(row.name) === slug);
  const matches = await findMatches();
  if (matches.length) return { matches };
  try {
    const record = await saveCoreRecord(client, table, {
      name, slug, directory_status: 'unlisted',
      ...(venue ? address_line_1 && { address_line_1 } : { artist_type }),
      ...(city && { city }), ...(region && { region }),
    }, { columns, signal });
    return { record };
  } catch (error) {
    if (error.code !== '23505') throw error;
    const existing = await findMatches();
    if (!existing.length) throw error;
    return { matches: existing };
  }
}

async function readSceneArtistIdentities(client, signal) {
  const { data, error } = await client.rpc('read_tvtt_artist_directory', {}, { get: true }).abortSignal(signal);
  if (error?.code === 'PGRST202') return [];
  if (error) throw new Error('Could not check the public Scene artist list.');
  return (Array.isArray(data) ? data : []).map(row => ({ artist_id: row.id, name: row.name,
    artist_type: row.artist_type, city: row.city, region: row.region, country: row.country, website_url: row.website_url }));
}

export async function loadGenreAssignment(client, type, scope, signal) {
  const { catalog } = await readGenreReview(client, signal);
  const byId = new Map(catalog.map(genre => [genre.id, genre]));
  // A genre packet shares taxonomy names and parent names. Internal IDs and descriptions stay private.
  const taxonomy = catalog.map(genre => ({ genre_id: genre.id, name: genre.name,
    parent_name: byId.get(genre.parent_genre_id)?.name || null }));
  if (type === 'genres') {
    return { rows: catalog.map(genre => ({ ...genre, genreNeedsReview: !genreComplete(genre) })), published: { genres: taxonomy } };
  }
  const [artists, published, links, publicLinks, sceneArtists] = await Promise.all([
    readRows(client, 'artists', 'id,name,updated_at', 'id', signal, scope ? [['organization_id', scope]] : []),
    readRows(client, 'published_artists', 'artist_id,name,artist_type,city,region,country,website_url', 'artist_id', signal),
    readRows(client, 'artist_genres', 'artist_id,genre_id,is_primary', 'artist_id,genre_id', signal),
    readRows(client, 'published_artist_genres', 'artist_id,genre_id,genre_name,is_primary', 'artist_id,genre_id', signal),
    readSceneArtistIdentities(client, signal),
  ]);
  const byArtist = new Map();
  for (const { artist_id, genre_id, is_primary } of links) {
    if (!byArtist.has(artist_id)) byArtist.set(artist_id, []);
    byArtist.get(artist_id).push({ genre_id, is_primary });
  }
  const publicByArtist = new Map([...sceneArtists, ...published].map(artist => [artist.artist_id, artist]));
  for (const { artist_id, genre_name, is_primary } of publicLinks) {
    const artist = publicByArtist.get(artist_id);
    if (artist) (artist.genres ||= []).push({ name: genre_name, role: is_primary ? 'primary' : 'secondary' });
  }
  return { rows: artists.map(artist => {
    const current = byArtist.get(artist.id) || [];
    return { ...artist, genre_classification: current, genreNeedsReview: artistGenreGaps(current).length > 0 };
  }), published: { artists: [...publicByArtist.values()], genres: taxonomy } };
}

export async function saveGenreResearch(client, { artistId, links, changes }, signal) {
  const { data, error } = await client.rpc('save_control_room_genre_review', {
    target_artist: artistId, expected_links: links, changes,
  }).abortSignal(signal);
  if (error?.code === 'PGRST202') throw new Error('Genre review is ready. Install the genre review SQL before saving classifications.');
  if (error) throw new Error(error.message || 'Could not save genre review.');
  if (!Array.isArray(data) || data.length !== changes.length) throw new Error('Core did not confirm the genre save. Refresh genre matches before retrying.');
  return data;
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
