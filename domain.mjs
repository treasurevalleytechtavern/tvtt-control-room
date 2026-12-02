const officeTimezone = 'America/Denver';
const openTaskStatuses = new Set(['open', 'in_progress', 'waiting', 'blocked']);
const terminalBookings = new Set(['cancelled', 'archived']);
const knownTicketExemptions = new Set(['door_only', 'not_required', 'sold_out', 'sales_ended']);
const attentionAssets = new Set(['needed', 'requested', 'in_progress', 'received', 'needs_review']);
const dateFormats = new Map();

export const index = rows => new Map(rows.map(row => [row.id, row]));

function group(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const value = row[key];
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(row);
  }
  return groups;
}

export const indexArtistGenres = (rows = []) => group(rows, 'artist_id');

export function lineupGenreIds(lineup, artistGenres) {
  const ids = new Set();
  for (const appearance of lineup) {
    if (appearance.appearance_status === 'cancelled' || appearance.appearance_status === 'withdrawn') continue;
    for (const link of artistGenres.get(appearance.artist_id) ?? []) ids.add(link.genre_id);
  }
  return ids;
}

export function eventGenreIds(workspace, eventId) {
  return [...new Set([
    ...(workspace.genresByEvent.get(eventId) ?? []).map(row => row.genre_id),
    ...lineupGenreIds(workspace.lineupByEvent.get(eventId) ?? [], workspace.artistGenresByArtist),
  ])];
}

export function buildWorkspace(raw) {
  return {
    ...raw,
    organizationById: index(raw.organizations),
    eventById: index(raw.events),
    websiteById: index(raw.websites),
    artistById: index(raw.artists),
    genreById: index(raw.genres),
    venueById: index(raw.venues),
    promoterById: index(raw.promoters),
    tourById: index(raw.tours),
    assetById: index(raw.assets),
    lineupByEvent: group(raw.event_artists, 'event_id'),
    appearancesByArtist: group(raw.event_artists, 'artist_id'),
    artistGenresByArtist: indexArtistGenres(raw.artist_genres),
    genresByEvent: group(raw.event_genres, 'event_id'),
    promotersByEvent: group(raw.event_promoters, 'event_id'),
    toursByEvent: group(raw.event_tours, 'event_id'),
    assetsByEvent: group(raw.event_assets, 'event_id'),
    eventsByAsset: group(raw.event_assets, 'asset_id'),
    ticketsByEvent: group(raw.ticket_links, 'event_id'),
    publicationsByEvent: group(raw.event_publications, 'event_id'),
  };
}

export function inClientScope(workspace, clientId) {
  if (!clientId) return workspace;
  const websites = workspace.websites.filter(site => site.organization_id === clientId);
  const websiteIds = new Set(websites.map(site => site.id));
  const event_publications = workspace.event_publications.filter(row => websiteIds.has(row.website_id));
  const matchedEvents = new Set(event_publications.map(row => row.event_id));
  const events = workspace.events.filter(row => row.organization_id === clientId || matchedEvents.has(row.id));
  const eventIds = new Set(events.map(row => row.id));
  const linkedTours = new Set();
  const linkedAssets = new Set();
  for (const event of events) {
    for (const tour of workspace.toursByEvent.get(event.id) || []) linkedTours.add(tour.tour_id);
    for (const asset of workspace.assetsByEvent.get(event.id) || []) linkedAssets.add(asset.asset_id);
  }
  return {
    ...workspace, websites, events, event_publications,
    tours: workspace.tours.filter(row => row.organization_id === clientId || linkedTours.has(row.id)),
    assets: workspace.assets.filter(row => row.organization_id === clientId || linkedAssets.has(row.id)),
    tasks: workspace.tasks.filter(row => row.organization_id === clientId || eventIds.has(row.event_id)),
  };
}

export function isPast(event, now = new Date()) {
  const date = event.end_date || event.event_date;
  if (!date) return false;
  const timezone = event.timezone || officeTimezone;
  if (!dateFormats.has(timezone)) {
    let format;
    try {
      format = new Intl.DateTimeFormat('en', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      format = new Intl.DateTimeFormat('en', { timeZone: officeTimezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    }
    dateFormats.set(timezone, format);
  }
  const parts = Object.fromEntries(dateFormats.get(timezone).formatToParts(now).map(part => [part.type, part.value]));
  return date < [parts.year, parts.month, parts.day].join('-');
}

export function isPastRecord(table, row, workspace, now = new Date()) {
  if (table === 'events') return isPast(row, now);
  if (!workspace || (table === 'tasks' && openTaskStatuses.has(row.status))) return false;
  if (row.event_id) {
    const event = workspace.eventById.get(row.event_id);
    return Boolean(event && isPast(event, now));
  }
  const tour = table === 'tours' ? row : workspace.tourById.get(row.tour_id);
  if (tour) return isPast({ event_date: tour.start_date, end_date: tour.end_date }, now);
  const assetId = table === 'assets' ? row.id : row.asset_id;
  const links = workspace.eventsByAsset.get(assetId) ?? [];
  return links.length > 0 && links.every(link => {
    const event = workspace.eventById.get(link.event_id);
    return event && isPast(event, now);
  });
}

export function isHistoricalRecord(table, row, workspace, now = new Date()) {
  return (table === 'assets' && row.status === 'archived') || isPastRecord(table, row, workspace, now);
}

export function httpUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch {
    return '';
  }
  return '';
}

const imageAssetTypes = new Set(['flyer', 'logo', 'photo', 'social_graphic', 'release_artwork', 'qr_code']);
const imageExtension = /\.(?:avif|gif|jpe?g|png|svg|webp)(?:[?#]|$)/i;

export function assetLinkUrl(value, origin) {
  const absolute = httpUrl(value);
  if (absolute) return absolute;
  const path = String(value ?? '').trim().replaceAll('\\', '/');
  const base = httpUrl(origin);
  if (!base.startsWith('https:') || !path.startsWith('/') || path.startsWith('//')) return '';
  return new URL(path, base).href;
}

export function assetImageCandidates(asset, origin) {
  const links = [asset.preview_url, asset.external_url, asset.download_url].filter(Boolean);
  const storageImage = asset.mime_type ? asset.mime_type.startsWith('image/')
    : imageAssetTypes.has(asset.asset_type) || [asset.storage_path, ...links].some(value => imageExtension.test(value || ''));
  if (asset.storage_bucket === 'private-media') return { urls: [], storageImage };
  const urls = [asset.thumbnail_url, ...links.filter(url => storageImage || imageExtension.test(url))]
    .map(url => assetLinkUrl(url, origin)).filter(url => url.startsWith('https:'));
  return { urls: [...new Set(urls)], storageImage };
}

export function label(value) {
  if (!value) return '—';
  if (value === 'local_support') return 'Local Support';
  return String(value).replaceAll('_', ' ').replace(/^./, initial => initial.toUpperCase());
}

export function clock(value, timezone = officeTimezone) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const options = { timeZone: timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
  try {
    return new Intl.DateTimeFormat('en-US', options).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: officeTimezone }).format(date);
  }
}

export function byDate(a, b) {
  return (a || '9999').localeCompare(b || '9999');
}

export function dashboard(scope, now = new Date()) {
  const current = scope.events.filter(event => !terminalBookings.has(event.status) && !isPast(event, now));
  const upcoming = current.filter(event => event.event_date).sort((a, b) => byDate(a.event_date, b.event_date));
  const outstanding = scope.tasks.filter(task => openTaskStatuses.has(task.status))
    .sort((a, b) => byDate(a.due_at, b.due_at));
  const missingAssetEvents = new Set(outstanding.filter(task => task.task_type === 'missing_asset')
    .map(task => task.event_id));
  const missingMedia = current.filter(event => missingAssetEvents.has(event.id)
    || (scope.assetsByEvent.get(event.id) || []).some(link => attentionAssets.has(scope.assetById.get(link.asset_id)?.status)));
  const missingTickets = current.filter(event => event.admission_type !== 'free'
    && !knownTicketExemptions.has(event.ticket_status)
    && (event.admission_type === 'paid' || ['on_sale', 'coming_soon'].includes(event.ticket_status))
    && !(scope.ticketsByEvent.get(event.id) || []).some(ticket => ticket.is_public && httpUrl(ticket.url)
      && !['inactive', 'sales_ended', 'sold_out'].includes(ticket.status)
      && !(ticket.sale_end_at && Date.parse(ticket.sale_end_at) <= now.getTime())));
  const scheduled = [];
  function addScheduled(at, event, reason, timezone) {
    if (at && Date.parse(at) > now.getTime()) scheduled.push({ event, at, reason, timezone });
  }
  for (const event of scope.events.filter(row => !terminalBookings.has(row.status))) {
    addScheduled(event.announcement_at, event, 'Event announcement', event.timezone || officeTimezone);
    for (const link of scope.lineupByEvent.get(event.id) || []) {
      if (link.appearance_status === 'confirmed') {
        addScheduled(link.announcement_at, event,
          `Artist · ${scope.artistById.get(link.artist_id)?.name || 'Lineup'}`, event.timezone || officeTimezone);
      }
    }
  }
  for (const row of scope.event_publications) {
    const event = scope.eventById.get(row.event_id);
    const site = scope.websiteById.get(row.website_id);
    if (event && !terminalBookings.has(event.status) && !['unpublished', 'rejected'].includes(row.status)) {
      addScheduled(row.publish_at, event, `${site?.name || 'Website'} · ${label(row.status)}`,
        site?.default_timezone || officeTimezone);
    }
  }
  return {
    upcoming,
    bookings: scope.events.filter(event => event.status === 'pending').sort((a, b) => byDate(a.event_date, b.event_date)),
    scheduled: scheduled.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    tickets: missingTickets,
    media: missingMedia,
    verification: current.filter(event => !['verified', 'verified_with_note'].includes(event.verification_status)),
    publications: scope.event_publications.filter(row => ['draft', 'pending_review'].includes(row.status)
      || (row.status === 'approved' && scope.eventById.get(row.event_id)?.publication_status === 'private'))
      .filter(row => !terminalBookings.has(scope.eventById.get(row.event_id)?.status)),
    tasks: outstanding,
  };
}
