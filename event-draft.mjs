import { httpUrl } from './domain.mjs';
import { eventArtistRoles } from './record-fields.mjs';

export const rowKeys = {
  lineup: 'artist_id', tickets: 'id', promoters: 'promoter_id', tours: 'tour_id', genres: 'genre_id',
  media: 'asset_id', publications: 'website_id', notes: 'id', research: 'id',
};

const eventFields = `organization_id venue_id name slug event_type event_date doors_time show_time
end_date end_time timezone age_restriction age_restriction_notes status cancellation_message short_description
description admission_type ticket_status tickets_on_sale_at advance_price door_price currency_code ticket_price_notes
info_url facebook_event_url seo_title seo_description announcement_at publication_status verification_status display_mode`.split(/\s+/);
const fields = {
  lineup: 'role appearance_status billing_order performance_order set_start_at set_end_at announcement_at',
  tickets: 'url label provider ticket_type status price currency_code sale_start_at sale_end_at is_primary is_public display_order',
  promoters: 'role display_order',
  tours: 'is_primary',
  genres: '',
  media: 'usage_role is_primary display_order',
  publications: 'status publish_at unpublish_at title_override short_description_override description_override seo_title_override seo_description_override slug_override ticket_label_override primary_asset_id display_mode_override is_featured display_order',
  notes: 'note_type title body is_pinned',
  research: 'source_id field_name previous_value observed_value result notes resolution_notes',
};
const detachable = new Set(['lineup', 'promoters', 'tours', 'genres', 'media']);

const normalize = value => typeof value === 'string' ? value.trim() || null : value ?? null;
const matching = (a, b) => normalize(a) === normalize(b);

export function eventSlug(value) {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function newEventDraft(snapshot, scope) {
  const event = snapshot ? { ...snapshot.event } : {
    organization_id: scope || null, name: '', status: 'pending', event_type: 'concert',
    admission_type: 'unknown', ticket_status: 'unknown', publication_status: 'private',
    verification_status: 'not_checked', display_mode: 'full',
  };
  return {
    frequency: snapshot?.series?.frequency || 'none',
    seriesUntil: snapshot?.series?.until || null,
    seriesScope: snapshot?.series ? 'one' : 'create',
    event, matchWebsites: !snapshot, new_artists: [], new_venues: [], new_sources: [],
    ...Object.fromEntries(Object.keys(rowKeys).map(section => [section, (snapshot?.[section] || []).map(row => ({ ...row }))])),
  };
}

const reviewOnlyFields = ['organization_id', 'slug', 'publication_status', 'verification_status',
  'display_mode', 'seo_title', 'seo_description'];

export function restoreSubmission(draft, changes = {}) {
  Object.assign(draft.event, changes.event);
  for (const [section, key] of Object.entries(rowKeys)) {
    const removed = new Set(changes.detach?.[section]);
    const rows = new Map(draft[section].filter(row => !removed.has(row[key])).map(row => [row[key], row]));
    for (const change of changes[section] || []) rows.set(change[key], { ...rows.get(change[key]), ...change });
    draft[section] = [...rows.values()];
  }
  draft.submission_note = changes.submission_note || '';
  draft.directory_request = changes.directory_request || '';
  draft.matchWebsites = false;
}

export function serializeSubmission(draft, snapshot, artwork) {
  const changes = serializeEventDraft(draft, snapshot, []);
  for (const field of reviewOnlyFields) delete changes.event[field];
  delete changes.match_websites;
  delete changes.recurrence;
  const attached = new Set(draft.media.map(row => row.asset_id));
  if (artwork.some(row => attached.has(row.id))) changes.artwork = artwork.filter(row => attached.has(row.id));
  for (const field of ['submission_note', 'directory_request']) {
    if (draft[field]?.trim()) changes[field] = draft[field].trim();
  }
  return changes;
}

function linkedToOrganization(directory, organization, registry, links, key) {
  if (!organization) return [];
  const sites = new Set(directory.websites.filter(site => site.organization_id === organization && ['active', 'development'].includes(site.status))
    .map(site => site.id));
  const referenced = new Set(directory[links].filter(row => sites.has(row.website_id)).map(row => row[key]));
  return directory[registry].filter(row => row.organization_id === organization || referenced.has(row.id));
}

export function associatedVenues(directory, organization) {
  return linkedToOrganization(directory, organization, 'venues', 'website_venues', 'venue_id');
}

export function associatedArtists(directory, organization) {
  return linkedToOrganization(directory, organization, 'artists', 'website_artists', 'artist_id')
    .filter(artist => !['inactive', 'disbanded', 'hiatus'].includes(artist.activity_status));
}

export function submissionOrganizationDefaults(directory, organizationId) {
  const organization = directory.organizations.find(row => row.id === organizationId);
  if (!organization) return {};
  const normalizeName = name => name?.trim().toLowerCase();
  const choose = (candidates, allowWebsiteFallback) => {
    const owned = candidates.filter(row => row.organization_id === organizationId);
    const choices = owned.length || !allowWebsiteFallback ? owned : candidates;
    if (choices.length === 1) return choices[0];
    const named = choices.filter(row => normalizeName(row.name) === normalizeName(organization.name));
    return named.length === 1 ? named[0] : undefined;
  };
  // Website targets may include touring acts and venues. The organization's own
  // registry entries take precedence over those website associations.
  const allowWebsiteFallback = ![...directory.venues, ...directory.artists].some(row => row.organization_id === organizationId);
  return {
    venue: choose(associatedVenues(directory, organizationId)
      .filter(row => ['active', 'unknown'].includes(row.activity_status)), allowWebsiteFallback),
    artist: choose(associatedArtists(directory, organizationId), allowWebsiteFallback),
  };
}

export function eligibleTours(directory, draft) {
  const organizations = new Set([draft.event.organization_id
    || directory.venues.find(venue => venue.id === draft.event.venue_id)?.organization_id]);
  const lineup = new Set(draft.lineup.filter(row => !['withdrawn', 'cancelled'].includes(row.appearance_status))
    .map(row => row.artist_id));
  for (const artist of directory.artists) {
    if (lineup.has(artist.id)) organizations.add(artist.organization_id);
  }
  return directory.tours.filter(tour => tour.organization_id && organizations.has(tour.organization_id));
}

export function suggestedWebsites(directory, draft) {
  const event = draft.event;
  const venue = directory.venues.find(row => row.id === event.venue_id);
  const artists = new Set(draft.lineup.filter(row => !['withdrawn', 'cancelled'].includes(row.appearance_status))
    .map(row => row.artist_id));
  const promoters = new Set(draft.promoters.map(row => row.promoter_id));
  const selected = new Set(draft.publications.map(row => row.website_id));
  const market = value => String(value || '').trim().toLowerCase();
  return directory.websites.filter(site => !selected.has(site.id) && ['active', 'development'].includes(site.status)
    && directory.organizations.some(organization => organization.id === site.organization_id && organization.status === 'active')
    && (site.organization_id === event.organization_id
      || (['venue', 'mixed'].includes(site.publishing_scope)
        && directory.website_venues.some(row => row.website_id === site.id && row.venue_id === event.venue_id))
      || (['artist', 'mixed'].includes(site.publishing_scope)
        && directory.website_artists.some(row => row.website_id === site.id && artists.has(row.artist_id)))
      || (['promoter', 'mixed'].includes(site.publishing_scope)
        && directory.website_promoters.some(row => row.website_id === site.id && promoters.has(row.promoter_id)))
      || (site.publishing_scope === 'community' && market(venue?.market) && market(venue.market) === market(site.market))));
}

function changedFields(row, original, keys) {
  return Object.fromEntries(keys.filter(key => key && key in row && (!original || !matching(row[key], original[key])))
    .map(key => [key, normalize(row[key])]));
}

export function prepareSeriesCancellation(draft, snapshot) {
  if (!snapshot?.series || snapshot.series.retired) throw new Error('Open a current series occurrence to cancel the series.');
  draft.seriesScope = 'all';
  draft.event.status = 'cancelled';
  draft.cancelSeries = true;
}

export function cancellingEntireSeries(draft, snapshot) {
  return snapshot?.series && draft.seriesScope === 'all' && draft.event.status === 'cancelled'
    && (draft.cancelSeries || snapshot.event.status !== 'cancelled');
}

export function serializeEventDraft(draft, snapshot, uploads) {
  const event = changedFields(draft.event, snapshot?.event, eventFields);
  if ((!snapshot || 'slug' in event) && !event.slug) event.slug = eventSlug([draft.event.name, draft.event.event_date].filter(Boolean).join(' '));
  if ('display_mode' in event && !event.display_mode) event.display_mode = 'full';
  // An already cancelled date must still send the explicit cancellation to its siblings.
  if (cancellingEntireSeries(draft, snapshot)) event.status = 'cancelled';
  const payload = { event, match_websites: draft.matchWebsites };
  if (draft.frequency && draft.frequency !== 'none') {
    payload.recurrence = { frequency: draft.frequency, scope: draft.seriesScope,
      until: draft.seriesScope === 'one' ? snapshot.series.until : draft.seriesUntil || null };
  }
  const detach = {};
  for (const [section, key] of Object.entries(rowKeys)) {
    const previous = new Map((snapshot?.[section] || []).map(row => [row[key], row]));
    const current = new Set(draft[section].map(row => row[key]));
    const changes = draft[section].flatMap(row => {
      const found = previous.get(row[key]);
      const values = changedFields(row, found, fields[section].split(' '));
      if (found && !Object.keys(values).length) return [];
      // The SQL operation uses this role when swapping a primary media association.
      if (section === 'media' && values.is_primary) values.usage_role = row.usage_role || 'general';
      return [{ [key]: row[key], ...values }];
    });
    const missing = [...previous.keys()].filter(id => !current.has(id));
    if (detachable.has(section) && missing.length) detach[section] = missing;
    if (changes.length) payload[section] = changes;
  }
  if (Object.keys(detach).length) payload.detach = detach;
  for (const [collection, used] of [
    ['new_artists', new Set(draft.lineup.map(row => row.artist_id))],
    ['new_venues', new Set([draft.event.venue_id])],
    ['new_sources', new Set(draft.research.map(row => row.source_id))],
  ]) {
    const rows = draft[collection].filter(row => used.has(row.id));
    if (rows.length) payload[collection] = rows;
  }
  if (uploads.length) payload.uploads = uploads;
  return payload;
}

export function hasRelatedChanges(payload) {
  return payload.match_websites || Object.keys(payload).some(key => !['event', 'match_websites'].includes(key));
}

export function sameEventSnapshot(before, after) {
  if (!before || !after) return before === after;
  const ordered = snapshot => ({
    event: snapshot.event,
    ...Object.fromEntries(Object.entries(rowKeys).map(([section, key]) => [section,
      [...(snapshot[section] || [])].sort((a, b) => String(a[key]).localeCompare(String(b[key])))])),
  });
  const canonical = (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value;
  return JSON.stringify(ordered(before), canonical) === JSON.stringify(ordered(after), canonical);
}

export function validateEventDraft(draft, snapshot, { incomplete = false, submission = false } = {}) {
  const event = draft.event;
  if (!incomplete && !normalize(event.name)) return ['details', 'Enter an event name.'];
  if (!submission && draft.frequency && draft.frequency !== 'none') {
    if (!event.event_date) return ['details', 'Choose the first performance date.'];
    if (snapshot?.series?.retired) return ['details', 'Extend the series from an active date before editing this occurrence.'];
    if (draft.seriesScope !== 'one' && draft.seriesUntil && draft.seriesUntil < (snapshot?.series?.scheduled || event.event_date)) {
      return ['details', 'The series end must be on or after this scheduled performance.'];
    }
  }
  if (submission && !incomplete && !event.event_date) return ['details', 'Enter the show date before submitting.'];
  if (!submission && event.slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(event.slug)) return ['publishing', 'Use lowercase letters, digits and hyphens in the event URL slug.'];
  if (!submission && !event.slug && !eventSlug([event.name, event.event_date].filter(Boolean).join(' '))) return ['publishing', 'Enter a URL slug using lowercase letters, digits and hyphens.'];
  if (event.end_date && event.event_date && event.end_date < event.event_date) return ['details', 'End date must be on or after the event date.'];
  if (event.timezone && event.timezone !== snapshot?.event.timezone) {
    try { new Intl.DateTimeFormat('en', { timeZone: event.timezone }); }
    catch { return ['details', 'Enter a valid timezone such as America/Denver.']; }
  }
  for (const key of ['info_url', 'facebook_event_url']) {
    if (event[key] && event[key] !== snapshot?.event[key] && !httpUrl(event[key])) return ['descriptions', 'Enter an HTTP or HTTPS information URL.'];
  }
  const previousTickets = new Map((snapshot?.tickets || []).map(ticket => [ticket.id, ticket.url]));
  if (draft.tickets.some(ticket => (!previousTickets.has(ticket.id) || previousTickets.get(ticket.id) !== ticket.url)
      && (!incomplete || ticket.url) && !httpUrl(ticket.url))) return ['tickets', 'Enter a valid HTTP or HTTPS URL for each new or changed ticket link.'];
  const ticketKeys = draft.tickets.filter(ticket => ticket.url).map(ticket => JSON.stringify([normalize(ticket.url), ticket.ticket_type]));
  if (new Set(ticketKeys).size !== ticketKeys.length) return ['tickets', 'Use each ticket URL and ticket type combination once.'];
  const prices = [event.advance_price, event.door_price, ...draft.tickets.map(ticket => ticket.price)];
  if (prices.some(price => price != null && (!Number.isFinite(Number(price)) || Number(price) < 0))) return ['tickets', 'Enter non-negative ticket prices.'];
  const currencies = [event.currency_code, ...draft.tickets.map(ticket => ticket.currency_code)];
  if (currencies.some(currency => currency && !/^[A-Z]{3}$/.test(currency))) return ['tickets', 'Enter a three-letter uppercase currency code such as USD.'];
  if (draft.tickets.some(ticket => ticket.sale_start_at && ticket.sale_end_at && ticket.sale_start_at > ticket.sale_end_at)) {
    return ['tickets', 'A ticket sale cannot end before it starts.'];
  }
  if (draft.lineup.some(row => !eventArtistRoles.includes(row.role))) return ['lineup', 'Choose a valid role for each artist.'];
  if (draft.lineup.some(row => row.set_start_at && row.set_end_at && row.set_start_at > row.set_end_at)) {
    return ['lineup', 'An artist’s set cannot end before it starts.'];
  }
  for (const [rows, keys, section] of [[draft.lineup, ['billing_order', 'performance_order'], 'lineup'],
    [draft.tickets, ['display_order'], 'tickets'], [draft.promoters, ['display_order'], 'promoters']]) {
    if (rows.some(row => keys.some(key => row[key] != null && (!Number.isInteger(row[key]) || row[key] < 1)))) {
      return [section, 'Use positive whole numbers for order fields.'];
    }
  }
  if (draft.publications.some(row => row.publish_at && row.unpublish_at && row.publish_at >= row.unpublish_at)) {
    return ['publishing', 'A website end date must be after its publish date.'];
  }
  if (draft.notes.some(note => !normalize(note.body))) return ['research', 'Enter text for each private note.'];
  if (draft.notes.some(note => !note.event_id) && !event.organization_id) return ['details', 'Select a client organization for new private notes.'];
  return null;
}
