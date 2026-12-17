const queries = {
  organizations: ['id,name,slug,status,organization_type,management_mode', 'id'],
  websites: ['id,organization_id,name,slug,website_url,status,default_timezone,show_cancelled_events', 'id'],
  events: ['id,organization_id,venue_id,name,event_date,end_date,doors_time,show_time,timezone,event_type,status,publication_status,verification_status,admission_type,ticket_status,tickets_on_sale_at,announcement_at,original_event_date,is_rescheduled,age_restriction,cancellation_message,short_description,info_url,updated_at', 'id'],
  artists: ['id,name,organization_id,city,region,artist_type,activity_status,directory_status,website_url,instagram_url,facebook_url,tiktok_url,spotify_url', 'id'],
  venues: ['id,name,organization_id,city,region,region_name,market,is_local,activity_status,venue_type,address_line_1,timezone,website_url,instagram_url,facebook_url,tiktok_url', 'id'],
  promoters: ['id,name,city,region,promoter_type,directory_status,website_url,instagram_url,facebook_url', 'id'],
  tours: ['id,organization_id,name,start_date,end_date,status,publication_status', 'id'],
  assets: ['id,organization_id,title,asset_type,status,publication_status,promo_need,include_in_street_team_downloads,download_scope,thumbnail_url,preview_url,external_url,download_url,alt_text,mime_type,storage_bucket,storage_path,updated_at', 'id'],
  tasks: ['id,organization_id,event_id,title,task_type,status,priority,due_at', 'id'],
  event_artists: ['id,event_id,artist_id,role,billing_order,appearance_status,announcement_at', 'id'],
  genres: ['id,name,slug,description,parent_genre_id', 'id'],
  artist_genres: ['artist_id,genre_id', 'artist_id,genre_id'],
  event_genres: ['event_id,genre_id', 'event_id,genre_id'],
  event_promoters: ['event_id,promoter_id,role,display_order', 'event_id,promoter_id'],
  event_tours: ['event_id,tour_id,is_primary', 'event_id,tour_id'],
  event_assets: ['event_id,asset_id,usage_role,is_primary', 'event_id,asset_id'],
  ticket_links: ['id,event_id,label,provider,url,status,ticket_type,sale_start_at,sale_end_at,is_primary,is_public,updated_at', 'id'],
  event_publications: ['id,event_id,website_id,status,source,publish_at,unpublish_at,title_override,slug_override,short_description_override,is_featured', 'id'],
};

export async function connect({ temporary = false } = {}) {
  const createClient = globalThis.supabase?.createClient;
  if (!createClient) throw new Error('The Supabase browser SDK did not load.');
  let config;
  try {
    const response = await fetch(new URL('./config.json', import.meta.url), { cache: 'no-store' });
    if (response.ok) config = await response.json();
  } catch {
    // Handle unreadable configuration along with missing or invalid settings.
  }
  const { projectUrl, publishableKey, assetBaseUrls = {}, imageUpload, localSetup = false } = config ?? {};
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(projectUrl ?? '') ||
      !/^sb_publishable_[\w-]+$/.test(publishableKey ?? '')) {
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
    throw new Error(local ? 'Set the Supabase project URL and publishable key in config.local.json, then retry.'
      : 'The site’s Supabase browser configuration is missing or invalid.');
  }
  const client = createClient(projectUrl, publishableKey, {
    auth: {
      storageKey: temporary ? 'tvtt-control-room-account-flow' : 'tvtt-control-room-auth',
      detectSessionInUrl: false,
      persistSession: !temporary,
      autoRefreshToken: !temporary,
    },
  });
  const projectRef = new URL(projectUrl).hostname.split('.')[0];
  return { client, assetBaseUrls, imageUpload, projectRef, localSetup };
}

export async function isAdministrator(client, userId) {
  const { data, error } = await client.from('platform_admins')
    .select('user_id').eq('user_id', userId).maybeSingle();
  if (error) throw new Error('TVTT Core could not verify administrator access.');
  return Boolean(data);
}

export async function saveCoreRecord(client, table, changes, { original, primary = ['id'], columns = 'id,updated_at', signal } = {}) {
  const relation = client.from(table);
  let query = original ? relation.update(changes) : relation.insert(changes);
  if (original) {
    for (const key of primary) query = query.eq(key, original[key]);
    if (original.updated_at) query = query.eq('updated_at', original.updated_at);
  }
  query = query.select(columns);
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('The record changed or is no longer accessible. Reload before saving again.');
  return data;
}

export async function saveEventDetails(client, event, changes) {
  if (!event.id || !event.updated_at) throw new Error('Refresh this event before saving.');
  if (event.event_date && changes.event_date && event.event_date !== changes.event_date) {
    changes = { ...changes, original_event_date: event.original_event_date || event.event_date, is_rescheduled: true };
  }
  const { data, error } = await client.from('events').update(changes)
    .eq('id', event.id).eq('updated_at', event.updated_at)
    .select(queries.events[0]).maybeSingle();
  if (error?.code === '42501') throw new Error('You do not have permission to edit this event.');
  if (error?.code === '23514') throw new Error('TVTT Core rejected these values. Check the date range and verification status.');
  if (error) throw new Error('The save could not be confirmed. Refresh the event before trying again.');
  if (!data) throw new Error('The event changed or is no longer editable. Close the editor, refresh, and compare before saving.');
  return data;
}

export async function saveTicketLink(client, eventId, ticket, changes) {
  const links = client.from('ticket_links');
  if (ticket.updated_at === undefined) throw new Error('Refresh this event before editing its ticket links.');
  const query = ticket.updated_at
    ? links.update(changes).eq('id', ticket.id).eq('event_id', eventId).eq('updated_at', ticket.updated_at)
    : links.insert({ ...changes, id: ticket.id, event_id: eventId });
  const { data, error } = await query.select(queries.ticket_links[0]).maybeSingle();
  if (error?.code === '42501') throw new Error('You do not have permission to save ticket links.');
  if (error?.code === '23505') throw new Error('This link may already have been saved. Refresh the event before adding it again.');
  if (error) throw new Error('The ticket link save could not be confirmed. Refresh the event before trying again.');
  if (!data) throw new Error('This ticket link changed or is no longer editable. Close the editor, refresh, and compare.');
  return data;
}

export async function attachEventAsset(client, eventId, assetId) {
  const { data, error } = await client.from('event_assets').upsert(
    { event_id: eventId, asset_id: assetId },
    { onConflict: 'event_id,asset_id', ignoreDuplicates: true },
  ).select(queries.event_assets[0]).maybeSingle();
  if (error) throw new Error('The asset could not be attached. Check your access or try attaching it again.');
  if (data) return data;
  const existing = await client.from('event_assets').select(queries.event_assets[0])
    .eq('event_id', eventId).eq('asset_id', assetId).maybeSingle();
  if (existing.error || !existing.data) throw new Error('The attachment could not be confirmed. Refresh the event before retrying.');
  return existing.data;
}

export const relationshipKeys = {
  event_assets: ['event_id', 'asset_id'],
  artist_assets: ['artist_id', 'asset_id'],
  venue_assets: ['venue_id', 'asset_id'],
  tour_assets: ['tour_id', 'asset_id'],
  event_artists: ['event_id', 'artist_id'],
  event_genres: ['event_id', 'genre_id'],
  event_promoters: ['event_id', 'promoter_id'],
  event_tours: ['event_id', 'tour_id'],
  artist_genres: ['artist_id', 'genre_id'],
  website_artists: ['website_id', 'artist_id'],
  website_venues: ['website_id', 'venue_id'],
  website_promoters: ['website_id', 'promoter_id'],
};

export async function supportsRelationshipDetach(client) {
  try {
    const { data, error } = await client.getOpenApiSpec();
    if (!error && data?.paths?.['/rpc/detach_record_relationship']?.post) return true;
    // Some projects omit callable functions from OpenAPI. A GET with an unsupported
    // relationship can only hit the installed function's validation in a read-only transaction.
    const zero = '00000000-0000-0000-0000-000000000000';
    const probe = await client.rpc('detach_record_relationship', {
      relationship: '__capability_check__', parent_id: zero, related_id: zero,
    }, { get: true });
    return probe.error?.code === '22023'
      && probe.error.message === 'A supported relationship and both record IDs are required';
  } catch {
    return false;
  }
}

export async function detachRecordRelationship(client, table, row) {
  const keys = Object.hasOwn(relationshipKeys, table) ? relationshipKeys[table] : null;
  if (!keys || !row?.[keys[0]] || !row?.[keys[1]]) throw new Error('This relationship cannot be removed.');
  const [parent, related] = keys;
  const { data, error } = await client.rpc('detach_record_relationship', {
    relationship: table,
    parent_id: row[parent],
    related_id: row[related],
  });
  if (error?.code === '42501') throw new Error('TVTT Core denied permission to remove this relationship.');
  if (error || typeof data !== 'boolean') {
    throw new Error('The removal could not be confirmed. Refresh the event before trying again.');
  }
  // A false result means the association was already absent.
  return data;
}

export async function registerPrivateAsset(client, owner, upload) {
  const { id, file, title, type, path, altText, creditText, dimensions } = upload;
  if (!upload.stored) {
    const { error } = await client.storage.from('private-media').upload(path, file, { upsert: false });
    // This draft always uses the same file and a fresh UUID path. A retry can follow a lost upload response.
    if (error && String(error.statusCode) !== '409' && error.error !== 'Duplicate') {
      throw new Error('The private upload could not be confirmed. Retry with this same file.');
    }
    upload.stored = true;
  }
  const asset = {
    id, organization_id: owner.organization_id, title, asset_type: type, file_name: file.name,
    file_size_bytes: file.size, mime_type: file.type, storage_bucket: 'private-media',
    storage_path: path, status: 'received', publication_status: 'private',
    ...(altText && { alt_text: altText }), ...(creditText && { credit_text: creditText }),
    ...(dimensions && { width_px: dimensions.width, height_px: dimensions.height }),
  };
  const { error } = await client.from('assets').upsert(asset, { onConflict: 'id', ignoreDuplicates: true });
  if (error) throw new Error('The file is in private storage, but its Media record could not be confirmed. Retry from this form.');
  return asset;
}

async function mediaVersion(client, asset) {
  if (asset.updated_at) return asset.updated_at;
  const { data, error } = await client.from('assets').select('status,publication_status,storage_path,updated_at')
    .eq('id', asset.id).maybeSingle();
  if (error) throw error;
  if (data?.updated_at && data.status === asset.status && data.publication_status === asset.publication_status
    && data.storage_path === asset.storage_path) return data.updated_at;
  throw new Error('This asset changed. Refresh Media and try again.');
}

async function mediaMutation(client, name, args) {
  const { data, error } = await client.rpc(name, args);
  if (error?.code === 'PGRST202') throw new Error('The TVTT Core Media release migration is required.');
  if (error) throw error;
  return data;
}

export async function saveMediaStatus(client, asset, status) {
  const version = await mediaVersion(client, asset);
  return mediaMutation(client, 'set_control_room_media_status', {
    target_asset: asset.id, expected_version: version, target_status: status,
  });
}

export async function saveMediaRelease(client, asset, action) {
  const version = await mediaVersion(client, asset);
  const release = action => mediaMutation(client, 'set_control_room_media_release', {
    target_asset: asset.id, expected_version: version, action,
  });
  if (action === 'publish' && asset.storage_bucket === 'private-media') {
    const plan = await release('prepare');
    const { error } = await client.storage.from('private-media').copy(
      plan.private_path, plan.public_path, { destinationBucket: 'public-media' },
    );
    // The completion check also handles a retry after a previous copy succeeded.
    try {
      return await release(action);
    } catch (releaseError) {
      if (error && releaseError.code === '22023') throw new Error('The file could not be copied to public storage. Retry publishing.');
      throw releaseError;
    }
  }
  return release(action);
}

export function mediaPublicUrl(client, asset) {
  return asset.storage_bucket === 'public-media' && asset.storage_path
    ? client.storage.from('public-media').getPublicUrl(asset.storage_path).data.publicUrl : '';
}

export async function assetStoragePreview(client, asset) {
  if (!asset.storage_path) return '';
  if (asset.storage_bucket === 'public-media') {
    return mediaPublicUrl(client, asset);
  }
  if (asset.storage_bucket === 'private-media') {
    const { data, error } = await client.storage.from('private-media').createSignedUrl(asset.storage_path, 300);
    if (!error) return data?.signedUrl || '';
  }
  return '';
}

export async function readWorkspace(client, signal) {
  const tables = await Promise.all(Object.entries(queries).map(async ([table, [fields, order]]) => [
    table, await readTable(client, table, fields, order, signal),
  ]));
  const workspace = Object.fromEntries(tables);
  try {
    const repeats = await readTable(client, 'control_room_event_repeats', 'event_id,frequency', 'event_id', signal);
    const byEvent = new Map(repeats.map(row => [row.event_id, row.frequency]));
    for (const event of workspace.events) {
      if (byEvent.has(event.id)) event.frequency = byEvent.get(event.id);
    }
  } catch (error) {
    // Older projects can still open the regular events workspace before migration.
    if (!['PGRST205', '42P01'].includes(error.code)) throw error;
  }
  return workspace;
}

export async function readRecordsByIds(client, table, fields, order, key, ids, signal) {
  const rows = [];
  // Limit the length of each PostgREST request URL. Each batch is also paginated.
  for (let offset = 0; offset < ids.length; offset += 100) {
    rows.push(...await readTable(client, table, fields, order, signal, [key, ids.slice(offset, offset + 100)]));
  }
  return rows;
}

export function readAccountMemberships(client, userId, signal) {
  return readTable(client, 'organization_memberships', 'organization_id,role,status', 'organization_id',
    signal, ['user_id', userId]);
}

const eventEditorDirectory = {
  organizations: 'id,name,status',
  venues: 'id,name,city,region,organization_id,activity_status,timezone,default_age_policy,market',
  artists: 'id,name,city,region,organization_id,activity_status',
  promoters: 'id,name',
  genres: 'id,name',
  artist_genres: 'artist_id,genre_id',
  tours: 'id,name,organization_id',
  assets: 'id,title,asset_type,status,storage_bucket,storage_path,mime_type,file_size_bytes',
  websites: 'id,name,organization_id,status,publishing_scope,auto_match_events,requires_approval,market',
  sources: 'id,title,url',
  website_venues: 'website_id,venue_id',
  website_artists: 'website_id,artist_id',
  website_promoters: 'website_id,promoter_id',
};
const draftRelatedTables = {
  lineup: ['event_artists', 'id'],
  tickets: ['ticket_links', 'id'],
  promoters: ['event_promoters', 'event_id,promoter_id'],
  tours: ['event_tours', 'event_id,tour_id'],
  genres: ['event_genres', 'event_id,genre_id'],
  media: ['event_assets', 'event_id,asset_id'],
  publications: ['event_publications', 'id'],
  notes: ['internal_notes', 'id'],
  research: ['verification_records', 'id'],
};

export function readEventWorkspaceSnapshot(client, id, signal) {
  const zero = '00000000-0000-0000-0000-000000000000';
  return client.rpc('event_workspace_snapshot', { target_event_id: id || zero }, { get: true })
    .abortSignal(signal);
}

export async function loadEventEditor(client, id, signal) {
  const discover = readEventWorkspaceSnapshot(client, id, signal);
  const directory = Promise.all(Object.entries(eventEditorDirectory).map(async ([table, fields]) => {
    const order = table.startsWith('website_') || table === 'artist_genres' ? fields : 'id';
    return [table, await readTable(client, table, fields, order, signal)];
  }));
  const [result, choices] = await Promise.all([discover, directory]);
  if (!result.error) {
    if (id && !result.data) throw new Error('This event is no longer available.');
    return { directory: Object.fromEntries(choices), snapshot: result.data, atomicSave: true };
  }
  if (result.error.code !== 'PGRST202') throw new Error('The event editor could not load. Close it and try again.');

  let snapshot = null;
  if (id) {
    const filter = ['event_id', id];
    const [events, sections] = await Promise.all([
      readTable(client, 'events', '*', 'id', signal, ['id', id]),
      Promise.all(Object.entries(draftRelatedTables).map(async ([section, [table, order]]) =>
        [section, await readTable(client, table, '*', order, signal, filter)])),
    ]);
    if (!events[0]) throw new Error('This event is no longer available.');
    snapshot = { event: events[0], ...Object.fromEntries(sections) };
  }
  return { directory: Object.fromEntries(choices), snapshot, atomicSave: false };
}

export async function saveEventWorkspace(client, id, revision, requestId, draft) {
  const { data, error } = await client.rpc(draft.recurrence ? 'save_recurring_event' : 'save_event_workspace', {
    target_event_id: id, expected_revision: revision, request_id: requestId, draft,
  });
  if (draft.recurrence && error?.code === 'PGRST202') throw new Error('Apply the recurring events migration before saving a series.');
  if (error?.code === '40001') throw new Error('This event or one of its links changed. Reopen it before saving.');
  if (error?.code === '23505') throw new Error('A slug, ticket, or linked record already exists. Check for duplicates.');
  if (error?.code === '23503') throw new Error('A related record is no longer available. Reopen the event and select it again.');
  if (error?.code === '42501') throw new Error('TVTT Core denied access to save this event.');
  if (error || data !== id) throw new Error(error?.message || 'The save could not be confirmed. Retry this same draft.');
  return data;
}

export async function saveBasicEvent(client, id, original, changes) {
  const now = new Date().toISOString();
  const values = { ...changes };
  if (changes.status === 'active' && original?.status !== 'active' && !original?.confirmed_at) values.confirmed_at = now;
  if (['verified', 'verified_with_note'].includes(changes.verification_status)
      && changes.verification_status !== original?.verification_status) values.last_verified_at = now;
  if (original) {
    await saveEventDetails(client, original, values);
    return id;
  }
  const { data, error } = await client.from('events').insert({
    ...values, id, publication_status: 'private',
  }).select('id').maybeSingle();
  if (error?.code === '23505') throw new Error('This event or its website slug already exists. Check Events before retrying.');
  if (error || !data) throw new Error(error?.message || 'The event save could not be confirmed.');
  return data.id;
}

export const eventUploadExtensions = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf',
};

export function eventUploadPath(eventId, assetId, mime) {
  return `control-room/event-drafts/${eventId}/${assetId}.${eventUploadExtensions[mime]}`;
}

export async function finishEventUpload(client, eventId, id, file, creditText) {
  const path = eventUploadPath(eventId, id, file.type);
  const { data: asset, error: metadataError } = await client.from('assets').select('id,status,file_size_bytes')
    .eq('id', id).eq('storage_bucket', 'private-media').eq('storage_path', path).maybeSingle();
  if (metadataError || !asset || Number(asset.file_size_bytes) !== file.size || !['needed', 'received'].includes(asset.status)) {
    throw new Error('Select the file reserved for this pending Media record.');
  }
  if (asset.status === 'received') return;
  const { error } = await client.storage.from('private-media').upload(path, file, { upsert: false });
  if (error && String(error.statusCode) !== '409' && error.error !== 'Duplicate') {
    throw new Error('The event was saved. This file has not uploaded yet.');
  }
  const credit = creditText?.trim();
  const result = await client.from('assets').update({ status: 'received', ...(credit && { credit_text: credit }) }).eq('id', id)
    .eq('storage_bucket', 'private-media').eq('storage_path', path).eq('status', 'needed').select('id').maybeSingle();
  if (result.error || !result.data) throw new Error('The upload was received. Retry to confirm its Media status.');
}

async function readTable(client, table, fields, order, signal, filter) {
  const rows = [];
  const size = 250;
  while (true) {
    let query = client.from(table).select(fields, { count: 'exact' });
    if (filter) query = Array.isArray(filter[1]) ? query.in(...filter) : query.eq(...filter);
    for (const column of order.split(',')) query = query.order(column);
    const { data, error, count } = await query.range(rows.length, rows.length + size - 1)
      .abortSignal(signal);
    if (error) throw Object.assign(new Error(`Could not load ${table.replaceAll('_', ' ')} (${error.code || 'connection error'}).`), { code: error.code });
    rows.push(...data);
    if (data.length === 0 || (count !== null && rows.length >= count)) return rows;
  }
}
