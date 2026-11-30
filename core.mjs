const queries = {
  organizations: ['id,name,status,organization_type', 'id'],
  websites: ['id,organization_id,name,slug,website_url,status,default_timezone,show_cancelled_events', 'id'],
  events: ['id,organization_id,venue_id,name,event_date,end_date,doors_time,show_time,timezone,event_type,status,publication_status,verification_status,admission_type,ticket_status,tickets_on_sale_at,announcement_at,original_event_date,is_rescheduled,age_restriction,cancellation_message,short_description,info_url', 'id'],
  artists: ['id,name,city,region,artist_type,activity_status,directory_status,website_url,instagram_url,facebook_url,tiktok_url,spotify_url', 'id'],
  venues: ['id,name,city,region,activity_status,venue_type,address_line_1,timezone,website_url,instagram_url,facebook_url,tiktok_url', 'id'],
  promoters: ['id,name,city,region,promoter_type,directory_status,website_url,instagram_url,facebook_url', 'id'],
  tours: ['id,organization_id,name,start_date,end_date,status,publication_status', 'id'],
  assets: ['id,organization_id,title,asset_type,status,publication_status,promo_need,include_in_street_team_downloads,download_scope', 'id'],
  tasks: ['id,organization_id,event_id,title,task_type,status,priority,due_at', 'id'],
  event_artists: ['id,event_id,artist_id,role,billing_order,appearance_status,announcement_at', 'id'],
  event_promoters: ['event_id,promoter_id,role,display_order', 'event_id,promoter_id'],
  event_tours: ['event_id,tour_id,is_primary', 'event_id,tour_id'],
  event_assets: ['event_id,asset_id,usage_role,is_primary', 'event_id,asset_id'],
  ticket_links: ['id,event_id,label,provider,url,status,ticket_type,sale_start_at,sale_end_at,is_primary,is_public', 'id'],
  event_publications: ['id,event_id,website_id,status,source,publish_at,unpublish_at,title_override,slug_override,short_description_override,is_featured', 'id'],
};

export async function connect() {
  const createClient = globalThis.supabase?.createClient;
  if (!createClient) throw new Error('The Supabase browser SDK did not load.');
  let config;
  try {
    const response = await fetch('./config.local.json', { cache: 'no-store' });
    if (response.ok) config = await response.json();
  } catch {
    // Handle unreadable configuration along with missing or invalid settings.
  }
  const { projectUrl, publishableKey } = config ?? {};
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(projectUrl ?? '') ||
      !/^sb_publishable_[\w-]+$/.test(publishableKey ?? '')) {
    throw new Error('Set the Supabase project URL and publishable key in config.local.json, then retry.');
  }
  return createClient(projectUrl, publishableKey, {
    auth: {
      storageKey: 'tvtt-control-room-auth',
      detectSessionInUrl: false,
    },
  });
}

export async function isAdministrator(client, userId) {
  const { data, error } = await client.from('platform_admins')
    .select('user_id').eq('user_id', userId).maybeSingle();
  if (error) throw new Error('TVTT Core could not verify administrator access.');
  return Boolean(data);
}

export async function readWorkspace(client, signal) {
  const tables = await Promise.all(Object.entries(queries).map(async ([table, [fields, order]]) => [
    table, await readTable(client, table, fields, order, signal),
  ]));
  return Object.fromEntries(tables);
}

async function readTable(client, table, fields, order, signal) {
  const rows = [];
  const size = 250;
  while (true) {
    let query = client.from(table).select(fields, { count: 'exact' });
    for (const column of order.split(',')) query = query.order(column);
    const { data, error, count } = await query.range(rows.length, rows.length + size - 1)
      .abortSignal(signal);
    if (error) throw new Error(`Could not load ${table.replaceAll('_', ' ')} (${error.code || 'connection error'}).`);
    rows.push(...data);
    if (data.length === 0 || (count !== null && rows.length >= count)) return rows;
  }
}
