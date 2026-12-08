import { readRecordsByIds } from './core.mjs';
import { eventGenreIds } from './domain.mjs';
import { recordTypes } from './record-fields.mjs';

export const exportableTables = new Set(['artists', 'events', 'venues', 'genres', 'promoters', 'websites']);

const reference = (index, id) => ({ id, name: index.get(id)?.name ?? null });
const genreReferences = (scope, ids) => ids.map(id => reference(scope.genreById, id))
  .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id));
const excludedFields = new Set(['created_by', 'updated_by', 'theme_settings', 'display_settings']);

function csvCell(value) {
  let text = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
  // Protect formula-like text on opening the CSV. Actual numeric values retain their signs.
  if (typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+@\-＝＋－＠])/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function serializeCsv(columns, rows) {
  const lines = [columns.map(csvCell).join(',')];
  for (const row of rows) lines.push(columns.map(column => csvCell(row[column])).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function eventLinks(scope, id, clientId) {
  const lineup = [...(scope.lineupByEvent.get(id) ?? [])]
    .sort((a, b) => (a.billing_order ?? Infinity) - (b.billing_order ?? Infinity))
    .map(link => ({ ...reference(scope.artistById, link.artist_id), role: link.role,
      billing_order: link.billing_order, appearance_status: link.appearance_status }));
  const promoters = [...(scope.promotersByEvent.get(id) ?? [])]
    .sort((a, b) => (a.display_order ?? Infinity) - (b.display_order ?? Infinity))
    .map(link => ({ ...reference(scope.promoterById, link.promoter_id), role: link.role, display_order: link.display_order }));
  const ticket_links = (scope.ticketsByEvent.get(id) ?? []).filter(link => link.is_public)
    .map(({ id, label, provider, url, status, ticket_type, is_primary, sale_start_at, sale_end_at }) =>
      ({ id, label, provider, url, status, ticket_type, is_primary, sale_start_at, sale_end_at }));
  const website_destinations = (scope.publicationsByEvent.get(id) ?? [])
    .filter(link => !clientId || scope.websiteById.get(link.website_id)?.organization_id === clientId)
    .map(({ website_id, status, publish_at, unpublish_at, title_override, slug_override, short_description_override, is_featured }) =>
      ({ ...reference(scope.websiteById, website_id), status, publish_at, unpublish_at,
        title_override, slug_override, short_description_override, is_featured }));
  return { lineup, genres: genreReferences(scope, eventGenreIds(scope, id)), promoters, ticket_links, website_destinations,
    tours: (scope.toursByEvent.get(id) ?? []).map(link => ({ ...reference(scope.tourById, link.tour_id), is_primary: link.is_primary })) };
}

const websiteTargets = [
  ['artists', 'artist_id', 'artistById'], ['venues', 'venue_id', 'venueById'], ['promoters', 'promoter_id', 'promoterById'],
];

async function readWebsiteTargets(client, scope, ids, signal) {
  const records = new Map(ids.map(id => [id, {}]));
  await Promise.all(websiteTargets.map(async ([table, key, index]) => {
    const fields = `website_id,${key}`;
    const links = await readRecordsByIds(client, `website_${table}`, fields, fields, 'website_id', ids, signal);
    for (const link of links) {
      const targets = records.get(link.website_id);
      (targets[table] ??= []).push(reference(scope[index], link[key]));
    }
  }));
  return records;
}

export async function buildRecordExport(client, { table, ids, scope, clientId }, signal) {
  if (!exportableTables.has(table)) throw new Error('This list cannot be exported.');
  const fields = recordTypes[table].fields.map(field => field.key).filter(key => !excludedFields.has(key));
  const columns = ['id', 'name', ...fields.filter(key => key !== 'id' && key !== 'name')];
  const relatedColumns = {
    events: ['venue_name', 'lineup', 'genres', 'promoters', 'tours', 'ticket_links', 'website_destinations'],
    artists: ['genres'], genres: ['parent_genre_name'], websites: ['artists', 'venues', 'promoters'],
  };
  if (fields.includes('organization_id')) columns.splice(columns.indexOf('organization_id') + 1, 0, 'organization_name');
  columns.push(...(relatedColumns[table] ?? []));

  const [details, targets] = await Promise.all([
    readRecordsByIds(client, table, fields.join(','), 'id', 'id', ids, signal),
    table === 'websites' ? readWebsiteTargets(client, scope, ids, signal) : null,
  ]);
  const byId = new Map(details.map(row => [row.id, row]));
  if (ids.some(id => !byId.has(id))) throw new Error('Some records changed or are no longer available. Refresh the list and try again.');
  const rows = ids.map(id => {
    const detail = byId.get(id);
    const row = { ...detail, organization_name: scope.organizationById.get(detail.organization_id)?.name };
    switch (table) {
      case 'events': return { ...row, venue_name: scope.venueById.get(row.venue_id)?.name, ...eventLinks(scope, id, clientId) };
      case 'artists': return { ...row, genres: genreReferences(scope, (scope.artistGenresByArtist.get(id) ?? []).map(link => link.genre_id)) };
      case 'genres': return { ...row, parent_genre_name: scope.genreById.get(row.parent_genre_id)?.name };
      case 'websites': return { ...row, artists: [], venues: [], promoters: [], ...targets.get(id) };
      default: return row;
    }
  });
  return serializeCsv(columns, rows);
}

export function downloadRecordExport(table, csv) {
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(value => String(value).padStart(2, '0')).join('-');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `tvtt-${table}-${date}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
