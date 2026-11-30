import { connect, isAdministrator, readWorkspace } from './core.mjs';
import { buildWorkspace, inClientScope, dashboard, isPast, label, clock, httpUrl, byDate } from './domain.mjs';

const $ = id => document.getElementById(id);
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => escapes[character]);
const join = (...values) => values.filter(Boolean).join(' · ');
const text = value => escape(value || '—');
const time = value => value?.slice(0, 5);
const tableLimit = 50;
const state = {
  client: null, user: null, authorized: false, generation: 0, request: null, data: null,
  screen: 'dashboard', scope: '', queue: 'upcoming', limit: tableLimit,
};

const screenInfo = {
  dashboard: ['Dashboard', 'Booking, promotion, and publishing queues.'],
  events: ['Events', 'Booking status, lineups, tickets, and website destinations.'],
  publishing: ['Publishing', 'Website destinations and approval status for each event.'],
  media: ['Media', 'Promotional assets and street-team download status.'],
  artists: ['Artists', 'Shared artist registry across all clients.'],
  venues: ['Venues', 'Shared venue registry across all clients.'],
  promoters: ['Promoters', 'Shared promoter registry across all clients.'],
  tours: ['Tours', 'Tour dates and publication status.'],
  tasks: ['Tasks', 'Operational work and due dates.'],
};
const queueNames = {
  upcoming: 'Upcoming events', bookings: 'Pending bookings', scheduled: 'Scheduled announcements',
  tickets: 'Missing ticket links', media: 'Promotional assets to resolve', verification: 'Unverified events',
  publications: 'Awaiting publication approval', tasks: 'Outstanding tasks',
};

function badge(value) {
  const tone = ['active', 'approved', 'ready', 'verified', 'verified_with_note', 'completed', 'published'].includes(value) ? 'good'
    : ['cancelled', 'blocked', 'rejected'].includes(value) ? 'bad'
      : ['pending', 'pending_review', 'needed', 'needs_review', 'critical', 'high'].includes(value) ? 'warn' : '';
  return `<span class="badge ${tone}">${escape(label(value))}</span>`;
}

function link(value, name) {
  const url = httpUrl(value);
  return url ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(name)}</a>` : '';
}

function eventButton(event, name) {
  return !event ? text(name) :
    `<button type="button" class="record-link" data-event="${escape(event.id)}">${text(name || event.name)}</button>`;
}

function venueLabel(venue) {
  return venue ? join(venue.name, [venue.city, venue.region].filter(Boolean).join(', ')) : '';
}

function option(value, name) {
  return new Option(name, value);
}

function replaceOptions(select, options, preferred) {
  select.replaceChildren(...options);
  if (options.some(item => item.value === preferred)) select.value = preferred;
}

function clearWorkspace() {
  state.request?.abort();
  state.request = null;
  state.data = null;
  state.scope = '';
  state.queue = 'upcoming';
  state.screen = 'dashboard';
  state.limit = tableLimit;
  $('inspector').close();
  $('inspector-title').textContent = '';
  $('inspector-subtitle').textContent = '';
  $('inspector-content').replaceChildren();
  $('results').replaceChildren();
  $('account-email').textContent = '';
  $('client').replaceChildren(option('', 'All clients'));
  $('search').value = '';
  $('filter').replaceChildren();
  $('sort').replaceChildren();
  $('include-past').checked = false;
  $('workspace-status').hidden = true;
}

function authScreen(message, { form = false, retry = false, error = false, account = false } = {}) {
  $('workspace').hidden = true;
  $('gate').hidden = false;
  $('account').hidden = !account;
  $('sign-in').hidden = !form;
  $('retry-auth').hidden = !retry;
  $('auth-status').textContent = message;
  $('auth-status').classList.toggle('error', error);
}

async function applySession(session, force = false) {
  const user = session?.user || null;
  if (!force && state.user && state.user.id === user?.id && state.authorized) return;
  const generation = ++state.generation;
  clearWorkspace();
  state.user = user;
  state.authorized = false;
  if (!user) {
    authScreen('Use your existing TVTT Core account.', { form: true });
    return;
  }
  $('account-email').textContent = user.email || 'Signed in';
  authScreen('Checking administrator access…', { account: true });
  try {
    const allowed = await isAdministrator(state.client, user.id);
    if (generation !== state.generation) return;
    if (!allowed) {
      authScreen('This account does not have TVTT Core administrator access.', { error: true, account: true });
      return;
    }
    state.authorized = true;
    $('gate').hidden = true;
    $('workspace').hidden = false;
    await refreshData();
  } catch (error) {
    if (generation !== state.generation) return;
    authScreen(error.message, { error: true, retry: true, account: true });
  }
}

async function start() {
  authScreen('Connecting to TVTT Core…', { account: Boolean(state.user) });
  try {
    if (!state.client) {
      state.client = await connect();
      let authChange;
      state.client.auth.onAuthStateChange((event, session) => {
        clearTimeout(authChange);
        authChange = setTimeout(() => void applySession(session), 0);
      });
      return;
    }
    const { data, error } = await state.client.auth.getSession();
    if (error) throw error;
    await applySession(data.session, true);
  } catch (error) {
    authScreen(state.client ? 'Could not restore your TVTT Core session. Check your connection and retry.' : error.message,
      { error: true, retry: true, account: Boolean(state.user) });
  }
}

function workspaceStatus(message, error = false) {
  $('workspace-status').textContent = message;
  $('workspace-status').hidden = !message;
  $('workspace-status').classList.toggle('error', error);
}

async function refreshData() {
  if (!state.authorized) return;
  state.request?.abort();
  const controller = new AbortController();
  state.request = controller;
  $('refresh').disabled = true;
  workspaceStatus('Loading TVTT Core records…');
  render();
  try {
    const raw = await readWorkspace(state.client, controller.signal);
    if (controller.signal.aborted) return;
    state.data = buildWorkspace(raw);
    const clients = state.data.organizations.filter(row => row.organization_type !== 'studio')
      .sort((a, b) => a.name.localeCompare(b.name));
    replaceOptions($('client'), [option('', 'All clients'), ...clients.map(row =>
      option(row.id, row.status === 'active' ? row.name : join(row.name, label(row.status))))], state.scope);
    state.scope = $('client').value;
    workspaceStatus('');
    render();
  } catch (error) {
    if (controller.signal.aborted) return;
    workspaceStatus(state.data ? `${error.message} Showing the last successful load.` : error.message, true);
    controller.abort();
    render();
  } finally {
    if (state.request === controller) {
      state.request = null;
      $('refresh').disabled = false;
    }
  }
}

const named = (row, field = 'name') => row[field] || '';
const field = (title, render) => ({ title, render });

function eventsTable(scope) {
  return [
    field('Event', row => eventButton(row)),
    field('Date', row => text(row.event_date)),
    field('Venue', row => text(venueLabel(scope.venueById.get(row.venue_id)))),
    field('Booking', row => badge(row.status)),
    field('Global approval', row => badge(row.publication_status)),
    field('Verification', row => badge(row.verification_status)),
  ];
}

function publishingTable(scope) {
  return [
    field('Event', row => eventButton(scope.eventById.get(row.event_id), row.title_override)),
    field('Website', row => text(scope.websiteById.get(row.website_id)?.name)),
    field('Global approval', row => badge(scope.eventById.get(row.event_id)?.publication_status)),
    field('Website approval', row => badge(row.status)),
    field('Publish time', row => text(clock(row.publish_at, scope.websiteById.get(row.website_id)?.default_timezone))),
    field('Featured', row => text(row.is_featured ? 'Yes' : 'No')),
  ];
}

const taskFields = [
  field('Task', row => text(row.title)),
  field('Type', row => escape(label(row.task_type))),
  field('Status', row => badge(row.status)),
  field('Priority', row => badge(row.priority)),
  field('Due', row => text(clock(row.due_at))),
];

function table(title, rows, fields, emptyMessage) {
  if (!rows.length) return `<p class="empty">${escape(emptyMessage)}</p>`;
  const headers = fields.map(col => `<th scope="col">${escape(col.title)}</th>`).join('');
  const data = rows.slice(0, state.limit).map(row =>
    `<tr>${fields.map(col => `<td>${col.render(row)}</td>`).join('')}</tr>`).join('');
  const shown = Math.min(state.limit, rows.length);
  return `<div class="table-heading"><h2 id="table-title">${escape(title)}</h2><span class="count" role="status">${shown} of ${rows.length}</span></div>
    <div class="table-wrap" role="region" aria-labelledby="table-title" tabindex="0">
      <table aria-labelledby="table-title"><thead><tr>${headers}</tr></thead><tbody>${data}</tbody></table>
    </div>${shown < rows.length ? '<p class="table-heading"><button type="button" id="show-more">Show more</button></p>' : ''}`;
}

function renderDashboard(scope) {
  const queues = dashboard(scope);
  const buttons = Object.entries(queueNames).map(([key, name]) =>
    `<button class="queue" type="button" data-queue="${key}" aria-pressed="${key === state.queue}">${name}<strong>${queues[key].length}</strong></button>`).join('');
  const descriptions = {
    tickets: 'Paid or ticketed events without a usable public ticket link on file.',
    media: 'Open missing-asset tasks and linked promotional assets that still need work.',
    scheduled: 'Upcoming event, confirmed artist, and website dates. Website dates can still require approval.',
  };
  let columns = eventsTable(scope);
  if (state.queue === 'publications') columns = publishingTable(scope);
  if (state.queue === 'tasks') columns = taskFields;
  if (state.queue === 'scheduled') columns = [
    field('Event', row => eventButton(row.event)),
    field('Announcement', row => text(row.reason)),
    field('Scheduled time', row => text(clock(row.at, row.timezone))),
  ];
  return `<div class="queue-grid" role="group" aria-label="Operational queues">${buttons}</div>
    ${descriptions[state.queue] ? `<p class="count">${descriptions[state.queue]}</p>` : ''}
    ${table(queueNames[state.queue], queues[state.queue], columns, 'No records in this queue.')}`;
}

function recordList(scope) {
  switch (state.screen) {
    case 'events': return {
      rows: scope.events.filter(row => $('include-past').checked || !isPast(row)),
      columns: eventsTable(scope), date: row => row.event_date, status: row => row.status,
      search: row => join(row.name, row.event_date, venueLabel(scope.venueById.get(row.venue_id)),
        ...(scope.lineupByEvent.get(row.id) || []).map(link => scope.artistById.get(link.artist_id)?.name),
        ...(scope.toursByEvent.get(row.id) || []).map(link => scope.tourById.get(link.tour_id)?.name)),
    };
    case 'publishing': return {
      rows: scope.event_publications, columns: publishingTable(scope), date: row => row.publish_at,
      status: row => row.status, name: row => row.title_override || scope.eventById.get(row.event_id)?.name || '',
      search: row => join(row.title_override, scope.eventById.get(row.event_id)?.name, scope.websiteById.get(row.website_id)?.name),
    };
    case 'media': return {
      rows: scope.assets, name: row => row.title, status: row => row.status,
      search: row => join(row.title, label(row.asset_type), row.promo_need, row.download_scope),
      columns: [
        field('Title', row => text(row.title)), field('Type', row => escape(label(row.asset_type))),
        field('Status', row => badge(row.status)), field('Release', row => badge(row.publication_status)),
        field('Street team', row => text(row.include_in_street_team_downloads ? label(row.download_scope || 'included') : '—')),
      ],
    };
    case 'tours': return {
      rows: scope.tours, date: row => row.start_date, status: row => row.status,
      columns: [
        field('Tour', row => text(row.name)), field('Start', row => text(row.start_date)),
        field('End', row => text(row.end_date)), field('Status', row => badge(row.status)),
        field('Publication', row => badge(row.publication_status)),
      ],
    };
    case 'tasks': return {
      rows: scope.tasks, name: row => row.title, date: row => row.due_at, status: row => row.status,
      search: row => join(row.title, label(row.task_type), label(row.priority), scope.eventById.get(row.event_id)?.name),
      columns: [...taskFields, field('Event', row => eventButton(scope.eventById.get(row.event_id)))],
    };
    default: {
      const status = row => row.activity_status || row.directory_status;
      const type = row => row.artist_type || row.venue_type || row.promoter_type;
      return {
        rows: scope[state.screen], status, search: row => join(row.name, row.city, row.region, label(type(row))),
        columns: [
          field('Name', row => text(row.name)), field('Location', row => text(join(row.city, row.region))),
          field('Type', row => escape(label(type(row)))), field('Status', row => badge(status(row))),
          field('Links', row => [link(row.website_url, 'Website'), link(row.instagram_url, 'Instagram'),
            link(row.facebook_url, 'Facebook'), link(row.tiktok_url, 'TikTok'), link(row.spotify_url, 'Spotify')].filter(Boolean).join(' · ') || '—'),
        ],
      };
    }
  }
}

function renderList(scope) {
  const { rows, columns, status, date, name = named, search = name } = recordList(scope);
  const filter = $('filter');
  const sort = $('sort');
  const statuses = [...new Set(rows.map(status).filter(Boolean))].sort();
  replaceOptions(filter, [option('', 'All statuses'), ...statuses.map(value => option(value, label(value)))], filter.value);
  const sortOptions = [option('name', 'Name A–Z'), option('name-desc', 'Name Z–A')];
  if (date) sortOptions.unshift(option('date', 'Date ascending'), option('date-desc', 'Date descending'));
  replaceOptions(sort, sortOptions, sort.value);
  const terms = $('search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = rows.filter(row => (!filter.value || status(row) === filter.value)
    && terms.every(term => search(row).toLowerCase().includes(term)));
  filtered.sort((a, b) => {
    const aName = name(a) || '';
    const bName = name(b) || '';
    if (date && sort.value.startsWith('date')) {
      if (!date(a) || !date(b)) return byDate(date(a), date(b)) || aName.localeCompare(bName);
      const comparison = sort.value === 'date-desc' ? byDate(date(b), date(a)) : byDate(date(a), date(b));
      return comparison || aName.localeCompare(bName);
    }
    return sort.value === 'name-desc' ? bName.localeCompare(aName) : aName.localeCompare(bName);
  });
  return table(screenInfo[state.screen][0], filtered, columns, 'No records match these filters.');
}

function render() {
  const [title, description] = screenInfo[state.screen];
  $('screen-title').textContent = title;
  $('screen-description').textContent = description;
  for (const button of $('navigation').querySelectorAll('button')) {
    if (button.dataset.screen === state.screen) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('client').disabled = !state.data;
  $('controls').hidden = !state.data || state.screen === 'dashboard';
  $('past-label').hidden = state.screen !== 'events';
  if (!state.data) return;
  const scope = inClientScope(state.data, state.scope);
  $('results').innerHTML = state.screen === 'dashboard' ? renderDashboard(scope) : renderList(scope);
}

function detailFields(fields) {
  const rows = fields.filter(([, value]) => value && value !== '—');
  return rows.length ? `<dl>${rows.map(([title, value]) =>
    `<dt>${escape(title)}</dt><dd>${escape(value)}</dd>`).join('')}</dl>` : '';
}

function detailList(title, items) {
  return `<section><h3>${escape(title)}</h3>${items.length
    ? `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>` : '<p>No records linked.</p>'}</section>`;
}

function openEvent(id) {
  const data = state.data;
  const event = data?.eventById.get(id);
  if (!event) return;
  const venue = data.venueById.get(event.venue_id);
  const timezone = event.timezone || venue?.timezone || undefined;
  $('inspector-title').textContent = event.name;
  $('inspector-subtitle').textContent = join(event.event_date, venueLabel(venue));
  const lineup = [...(data.lineupByEvent.get(id) || [])]
    .sort((a, b) => (a.billing_order ?? Infinity) - (b.billing_order ?? Infinity))
    .map(row => escape(join(data.artistById.get(row.artist_id)?.name, label(row.role), label(row.appearance_status),
      row.announcement_at && `Announces ${clock(row.announcement_at, timezone)}`)));
  const tickets = [...(data.ticketsByEvent.get(id) || [])].sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
    .map(row => join(link(row.url, row.label || row.provider || 'Ticket link') || text(row.label || row.provider),
      escape(label(row.status)), row.is_public ? 'Public' : 'Private', row.sale_start_at && escape(`Sale starts ${clock(row.sale_start_at, timezone)}`),
      row.sale_end_at && escape(`Sale ends ${clock(row.sale_end_at, timezone)}`)));
  const publications = (data.publicationsByEvent.get(id) || []).map(row => {
    const site = data.websiteById.get(row.website_id);
    return escape(join(site?.name, label(row.status), row.title_override && `Title: ${row.title_override}`,
      row.is_featured && 'Featured', row.publish_at && clock(row.publish_at, site?.default_timezone),
      row.unpublish_at && `Unpublishes ${clock(row.unpublish_at, site?.default_timezone)}`));
  });
  const assets = (data.assetsByEvent.get(id) || []).map(row => {
    const asset = data.assetById.get(row.asset_id);
    return escape(join(asset?.title, label(asset?.status), label(row.usage_role), row.is_primary && 'Primary'));
  });
  const associations = [
    ...(data.promotersByEvent.get(id) || []).map(row => escape(join(data.promoterById.get(row.promoter_id)?.name, label(row.role)))),
    ...(data.toursByEvent.get(id) || []).map(row => escape(join(data.tourById.get(row.tour_id)?.name, row.is_primary && 'Primary tour'))),
  ];
  $('inspector-content').innerHTML = `<section>${detailFields([
    ['Client', data.organizationById.get(event.organization_id)?.name],
    ['Booking', label(event.status)], ['Global approval', label(event.publication_status)],
    ['Verification', label(event.verification_status)], ['Event type', label(event.event_type)],
    ['Admission', label(event.admission_type)], ['Ticket status', label(event.ticket_status)],
    ['Doors', time(event.doors_time)], ['Show time', time(event.show_time)], ['Timezone', timezone],
    ['Age restriction', event.age_restriction], ['Announcement', clock(event.announcement_at, timezone)],
    ['Ticket sale starts', clock(event.tickets_on_sale_at, timezone)],
    ['Original date', event.is_rescheduled && event.original_event_date],
    ['Cancellation', event.status === 'cancelled' && event.cancellation_message],
    ['Description', event.short_description],
  ])}${httpUrl(event.info_url) ? `<p>${link(event.info_url, 'Event information')}</p>` : ''}</section>
    ${detailList('Lineup', lineup)}${detailList('Tickets', tickets)}${detailList('Website destinations', publications)}
    ${detailList('Promotional assets', assets)}${detailList('Promoters and tours', associations)}`;
  $('inspector').showModal();
}

$('sign-in').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  $('auth-status').textContent = 'Signing in…';
  $('auth-status').classList.remove('error');
  try {
    const { error } = await state.client.auth.signInWithPassword({
      email: $('email').value.trim(), password: $('password').value,
    });
    if (error) throw error;
    $('email').value = '';
  } catch (error) {
    const message = error.code === 'invalid_credentials'
      ? 'Sign-in failed. Check your email and password.'
      : 'Sign-in could not be completed. Try again or check your TVTT Core account.';
    authScreen(message, { form: true, error: true });
  } finally {
    $('password').value = '';
    button.disabled = false;
  }
});

$('sign-out').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const { error } = await state.client.auth.signOut({ scope: 'local' });
    if (error) throw error;
    await applySession(null);
  } catch {
    if (state.authorized) workspaceStatus('Sign-out failed. Try again.', true);
    else authScreen('Sign-out failed. Try again.', { error: true, account: true });
  } finally {
    button.disabled = false;
  }
});

$('retry-auth').addEventListener('click', start);
$('refresh').addEventListener('click', refreshData);
$('client').addEventListener('change', event => {
  state.scope = event.target.value;
  state.limit = tableLimit;
  render();
});
$('navigation').addEventListener('click', event => {
  const button = event.target.closest('[data-screen]');
  if (!button) return;
  state.screen = button.dataset.screen;
  state.limit = tableLimit;
  $('search').value = '';
  $('filter').replaceChildren();
  $('sort').replaceChildren();
  render();
  $('screen-title').focus();
});
$('results').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.event) openEvent(button.dataset.event);
  if (button.dataset.queue) {
    state.queue = button.dataset.queue;
    state.limit = tableLimit;
    render();
    $('results').querySelector('[aria-pressed="true"]').focus();
  }
  if (button.id === 'show-more') {
    const last = state.limit;
    state.limit += tableLimit;
    render();
    const row = $('results').querySelectorAll('tbody tr')[last];
    const focus = row?.querySelector('button, a') || $('results').querySelector('.table-wrap');
    focus?.focus();
    row?.scrollIntoView({ block: 'nearest' });
  }
});
for (const id of ['search', 'filter', 'sort', 'include-past']) {
  $(id).addEventListener(id === 'search' ? 'input' : 'change', () => {
    state.limit = tableLimit;
    render();
  });
}

void start();
