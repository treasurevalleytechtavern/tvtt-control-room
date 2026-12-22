import { createPublisher } from './oathbound.mjs';
import { connect, isAdministrator, readWorkspace, readAccountMemberships, saveTicketLink, attachEventAsset,
  supportsRelationshipDetach, detachRecordRelationship, relationshipKeys, registerPrivateAsset, assetStoragePreview,
  eventUploadExtensions, mediaPublicUrl, saveMediaRelease, saveMediaStatus } from './core.mjs';
import { imageUploadDetails, prepareImageUpload } from './image-upload.mjs';
import { buildWorkspace, inClientScope, dashboard, isHistoricalRecord, eventGenreIds, label, clock, httpUrl, assetImageCandidates, byDate } from './domain.mjs';
import { assetPreviewPanel, loadMediaThumbnails, mediaThumbnail, mountAssetPreview } from './media-preview.mjs';
import { createRecordsWorkspace } from './records.mjs';
import { createClientWorkspace } from './client-workspace.mjs';
import { createClientEventDetails, createDirectoryProfiles, directoryLink } from './directory-profiles.mjs';
import { createEventEditor } from './event-editor.mjs';
import { recordTypes } from './record-fields.mjs';
import { createMyAccount } from './my-account.mjs';
import { readEmailLink } from './auth-flow.mjs';
import { compareArtistNames } from './artist-sort-v1.mjs';
import { bindTableSort, nextSort, sortHeader, sortTableRows } from './table-sort.mjs';
import { confirmScenePublication, readScenePublications, sceneDirectoryUrl } from './artist-directory.mjs';
import { createResearchWorkbench } from './research-workbench.mjs';
import { buildRecordExport, downloadRecordExport, exportableTables } from './record-export.mjs';

const $ = id => document.getElementById(id);
const clientPublisher = createPublisher($('client-music'));
const publisher = createPublisher($('ob-publishing'));
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => escapes[character]);
const join = (...values) => values.filter(Boolean).join(' · ');
const text = value => escape(value || '—');
const time = value => value?.slice(0, 5);
const tableLimit = 50;
let stopMediaThumbnails;
const clientEventPageSize = 10;
const hasMagicLink = () => new URLSearchParams(location.hash.slice(1)).getAll('type').includes('magiclink');
let magicSignIn = hasMagicLink() ? readEmailLink(['magiclink']) : undefined;
window.addEventListener('hashchange', () => {
  if (hasMagicLink()) location.reload();
});
let accountCompletion;
try {
  const completedFlow = sessionStorage.getItem('tvtt-control-room-account-completion');
  sessionStorage.removeItem('tvtt-control-room-account-completion');
  if (completedFlow === 'recovery') accountCompletion = 'Your password was reset. Sign in with your new password.';
  if (completedFlow === 'invite') accountCompletion = 'Your invitation was accepted. Sign in with your new password.';
} catch {
  // The sign-in form also works when browser storage is unavailable.
}
const datedScreens = { events: 'events', publishing: 'event_publications', media: 'assets', tours: 'tours', tasks: 'tasks' };
const relatedRecordEditors = new Map();
const pendingMediaChanges = new Map();
const sceneRegistries = ['artists', 'venues'];
const pendingSceneConfirmations = new Set();
const state = {
  client: null, user: null, platformAdmin: false, generation: 0, request: null, data: null,
  administratorStatus: 'checking', memberships: null, clientOrganizations: null, organizationAccessFailed: false,
  screen: 'dashboard', scope: '', queue: 'upcoming', limit: tableLimit,
  tableSort: new Map(),
  inspectedEvent: null, eventDraft: null,
  inspectedAsset: null, assetBaseUrls: {}, canDetachRelationships: false, returnScreen: null, returnEvent: null,
  recordRefresh: null, projectRef: '', eventSection: 'overview', assetReturnEvent: null, editorReturnEvent: null,
  membershipLookup: null,
  accessDirectoryRequest: null,
  displayNameEdit: null,
  clientEvents: [], clientEventRequest: null, clientEditorWork: null,
  scenePublications: {}, sceneNotice: null,
  csvList: null, csvJob: null,
};
const myAccount = createMyAccount($('my-account'), user => {
  if (state.user?.id !== user?.id) return;
  state.user = user;
  renderAccount();
}, () => $('account-summary').focus());
const records = createRecordsWorkspace($('records'), {
  getScope: () => state.scope,
  getClient: () => state.platformAdmin && state.client,
  canDetach: () => state.platformAdmin && state.canDetachRelationships,
  onChange: () => { state.recordRefresh = refreshData(); },
  onPublicationChange: updateScenePublication,
  getImageUploadSettings: () => state.imageUpload,
  assetOrigin: asset => assetBase(asset),
  onEventEdit: launchEventEditor,
  onCreateRelated: openRelatedRecord,
  isPastRecord: (table, row, now) => isHistoricalRecord(table, row, state.data, now),
});
const research = createResearchWorkbench($('research-workbench'), {
  getContext: () => state.platformAdmin && { client: state.client, scope: state.scope, project: state.projectRef, directory: state.data },
  onApplied: () => { void refreshData(); },
  onHandoff: (table, draft) => {
    if (!state.platformAdmin || state.screen !== 'research') return;
    if (table === 'events') launchEventEditor(draft.target.id, { research: draft });
    else openManagement(table, draft.target.id, draft.target.id ? 'edit' : 'new', null, draft);
  },
  onInspect: (table, id) => {
    if (!state.platformAdmin || state.screen !== 'research') return;
    if (table === 'events') launchEventEditor(id);
    else openManagement(table, id);
  },
});
const unifiedEditor = createEventEditor($('unified-event-editor'), {
  getClient: () => state.platformAdmin && state.client,
  getImageUploadSettings: () => state.imageUpload,
  getScope: () => state.scope,
  getSetupProjectRef: () => state.localSetup ? state.projectRef : null,
  onCreateRelated: openRelatedRecord,
  onSaved: async id => {
    const generation = state.generation;
    state.editorReturnEvent = null;
    await refreshData();
    if (generation !== state.generation) return;
    if (state.data?.eventById.has(id)) openEvent(id, 'Event saved to TVTT Core.');
    else workspaceStatus('Event saved to TVTT Core. Refresh the list to view it.');
  },
  onCancel: () => {
    const id = state.editorReturnEvent;
    state.editorReturnEvent = null;
    if (id) openEvent(id);
  },
});
const clientEditorDialog = $('unified-event-editor').cloneNode(true);
clientEditorDialog.id = 'client-event-editor';
clientEditorDialog.setAttribute('aria-labelledby', 'client-event-editor-title');
clientEditorDialog.querySelector('h2').id = 'client-event-editor-title';
$('unified-event-editor').after(clientEditorDialog);
const clientWorkspace = createClientWorkspace({
  editorDialog: clientEditorDialog, reviewDialog: $('publish-client-show'),
  adminPanel: $('admin-submissions'), clientPanel: $('client-submissions'),
  artworkPanel: $('client-artwork'), memberPanel: $('client-members'),
  getClient: () => state.user && state.client,
  getImageUploadSettings: () => state.imageUpload,
  onProfile: (...args) => void directoryProfiles.open(...args),
  getOrganizations: () => (state.data?.organizations ?? []).filter(org => org.status === 'active').sort((a, b) => a.name.localeCompare(b.name)),
  onChange: () => {
    if (state.platformAdmin) return refreshData();
    const org = selectedClientOrganization();
    if (org) return loadClientEvents(org);
  },
});
const directoryProfiles = createDirectoryProfiles($('directory-profile'), {
  getClient: () => state.user && state.client,
  onAdminEdit: (table, id) => openManagement(table, id, 'edit'),
  onSaved: context => {
    if ($('client-event-details').open && context.organization && context.event) {
      return clientEventDetails.open(context.organization, context.event);
    }
  },
});
const clientEventDetails = createClientEventDetails($('client-event-details'), {
  getClient: () => state.user && state.client,
  onProfile: (...args) => void directoryProfiles.open(...args),
});
const managedScreens = {
  events: ['events', 'event'], publishing: ['event_publications', 'website destination'],
  websites: ['websites', 'website'],
  media: ['assets', 'asset record'], artists: ['artists', 'artist'], venues: ['venues', 'venue'],
  promoters: ['promoters', 'promoter'], genres: ['genres', 'genre'], tours: ['tours', 'tour'], tasks: ['tasks', 'task'],
};
const eventEditors = {
  event_artists: 'lineup entry', event_genres: 'event genre', event_promoters: 'event promoter',
  event_tours: 'event tour', event_publications: 'website destination', internal_notes: 'note', tasks: 'task',
};
const eventRelationships = {
  event_assets: ['assetsByEvent', 'assetById'],
  event_artists: ['lineupByEvent', 'artistById'],
  event_genres: ['genresByEvent', 'genreById'],
  event_promoters: ['promotersByEvent', 'promoterById'],
  event_tours: ['toursByEvent', 'tourById'],
};

const screenInfo = {
  music: ['Music', 'Manage releases, track lists, videos and publication schedules.'],
  dashboard: ['Dashboard', 'Booking, promotion, and publishing queues.'],
  submissions: ['Submissions', 'Client drafts, proposed changes, and website approvals.'],
  events: ['Events', 'Booking status, lineups, tickets, and website destinations.'],
  publishing: ['Publishing', 'Website destinations and approval status for each event.'],
  websites: ['Websites', 'View and manage client websites and publishing settings.'],
  media: ['Media', 'Review the preview, set Status to Ready, then use Release to publish.'],
  artists: ['Artists', 'Artists owned by active clients appear first.'],
  venues: ['Venues', 'Venues owned by active clients appear first.'],
  promoters: ['Promoters', 'Shared promoter registry across all clients.'],
  genres: ['Genres', 'Manage shared genres and their parent genres.'],
  research: ['Research Workbench', 'Prepare research packets and review proposed changes privately.'],
  tours: ['Tours', 'Tour dates and publication status.'],
  tasks: ['Tasks', 'Operational work and due dates.'],
  records: ['Manage records', 'Create and edit records and manage their related information across TVTT Core.'],
  access: ['Access Management', 'Assign an existing Supabase account to an organization or update its membership.'],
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

function manageButton(table, row, name, edit = false) {
  return `<button type="button" class="record-link" data-manage="${table}" data-record-id="${escape(row.id)}"
    ${edit ? `data-record-mode="edit" aria-label="Edit ${escape(name || 'record')}"` : ''}>${edit ? 'Edit' : text(name)}</button>`;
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

const administratorLabels = {
  checking: 'Checking access', verified: 'Verified platform administrator',
  denied: 'No platform administrator access', unavailable: 'Could not verify administrator access',
};
const organizationRole = role => role === 'admin' ? 'Organization administrator' : `Organization ${role}`;
const clientEditorRoles = new Set(['owner', 'admin', 'editor']);
const selectedClientOrganization = () => state.clientOrganizations?.find(row => row.id === $('client-organization').value);

function renderAccount() {
  if (!state.user) return;
  const clientOrganization = state.clientOrganizations?.find(row => row.id === $('client-organization').value);
  const scope = state.platformAdmin ? state.data?.organizationById.get(state.scope) : clientOrganization;
  const role = state.platformAdmin ? 'Platform administrator'
    : clientOrganization ? organizationRole(clientOrganization.role) : 'Signed-in user';
  $('account-role').textContent = role;
  $('account-scope').textContent = scope?.name || (state.platformAdmin ? 'All Organizations' : 'No organization');
  $('account-summary').title = join(role, $('account-scope').textContent);
  $('account-email').textContent = state.user.email || state.user.phone || state.user.id;
  const adminStatus = $('account-admin-status');
  $('account-admin').hidden = state.administratorStatus === 'denied';
  adminStatus.textContent = administratorLabels[state.administratorStatus];
  adminStatus.classList.toggle('good', state.administratorStatus === 'verified');
  adminStatus.classList.toggle('warn', state.administratorStatus === 'unavailable');
  adminStatus.classList.toggle('bad', state.administratorStatus === 'denied');

  const organizations = [...(state.platformAdmin ? state.data?.organizations ?? [] : state.clientOrganizations ?? [])];
  organizations.sort((a, b) => a.name.localeCompare(b.name));
  const items = organizations.map(organization => {
    const membership = state.memberships?.get(organization.id);
    const item = document.createElement('li');
    item.className = 'account-organization';
    if (organization.id === scope?.id) item.setAttribute('aria-current', 'true');
    const name = document.createElement('strong');
    name.textContent = organization.name;
    const metadata = document.createElement('span');
    metadata.className = 'account-org-meta';
    const mode = organization.management_mode === 'self_service'
      ? 'Self-service' : organization.management_mode && label(organization.management_mode);
    const membershipRole = membership?.role
      ? `${label(membership.role)} membership${membership.status === 'inactive' ? ' (inactive)' : ''}` : '';
    metadata.textContent = state.platformAdmin
      ? join(mode, membershipRole, organization.status !== 'active' && label(organization.status))
      : organizationRole(organization.role);
    item.append(name, metadata);
    return item;
  });
  $('account-organizations').replaceChildren(...items);
  const accessStatus = $('account-access-status');
  if (!state.platformAdmin) {
    if (state.organizationAccessFailed || state.administratorStatus === 'unavailable') accessStatus.textContent = 'Organization access could not be verified.';
    else if (state.clientOrganizations === null) accessStatus.textContent = 'Checking organization access…';
    else accessStatus.textContent = organizations.length ? '' : 'No active organization access.';
  } else if (!state.data) {
    accessStatus.textContent = state.organizationAccessFailed
      ? 'Could not load organization access.' : 'Loading organizations…';
  } else {
    accessStatus.textContent = organizations.length ? 'Access through your platform administrator role.' : 'No organizations found.';
  }
  accessStatus.hidden = !accessStatus.textContent;
  const membershipStatus = $('account-membership-status');
  membershipStatus.hidden = !(state.platformAdmin && state.data && state.memberships === null);
  membershipStatus.textContent = membershipStatus.hidden ? '' : 'Membership roles could not be loaded.';
}

function renderClientOrganization() {
  const organization = state.clientOrganizations?.find(row => row.id === $('client-organization').value);
  if (!organization) return;
  if (clientEditorRoles.has(organization.role)) {
    void clientPublisher.show({client:state.client, member:organization, screen:'music'},true);
  } else clientPublisher.reset();
  $('client-title').textContent = organization.name;
  $('client-role').textContent = organizationRole(organization.role);
  void clientWorkspace.load(organization.id, organization.role);
  void loadClientEvents(organization);
  renderAccount();
}

async function loadClientEvents(organization, append = false) {
  state.clientEventRequest?.abort();
  const request = new AbortController();
  state.clientEventRequest = request;
  const status = $('client-events-status');
  const more = $('load-more-client-events');
  const editor = clientEditorRoles.has(organization.role);
  more.disabled = true;
  if (!append) {
    $('client-editor-work').hidden = !editor;
    $('client-editor-work-status').textContent = editor ? 'Loading review tasks…' : '';
    $('client-editor-checklist').replaceChildren();
    state.clientEditorWork = null;
    state.clientEvents = [];
    $('client-event-list').replaceChildren();
    more.hidden = true;
  }
  status.textContent = append ? 'Loading more events…' : 'Loading events…';
  try {
    const params = { target_organization: organization.id };
    const [{ data, error }, work] = await Promise.all([
      state.client.rpc('read_control_room_client_event_page', { ...params, page_offset: state.clientEvents.length }).abortSignal(request.signal),
      editor && !append ? Promise.resolve(state.client.rpc('read_control_room_editor_work', params).abortSignal(request.signal))
        .catch(error => ({ error })) : null,
    ]);
    if (request.signal.aborted) return;
    if (error) throw error;
    state.clientEvents = [...state.clientEvents, ...data];
    if (editor && (work || state.clientEditorWork)) renderClientEditorWork(work ?? { data: state.clientEditorWork });
    more.hidden = data.length < clientEventPageSize;
    status.textContent = state.clientEvents.length ? `${state.clientEvents.length} loaded` : 'No events available yet.';
    if (!state.clientEvents.length) return;
    $('client-event-list').innerHTML = `<ul>${state.clientEvents.map(row => {
      const draft = row.status === 'pending' && row.publication_status === 'private';
      const title = escape(row.name);
      const publication = row.publication_status === 'approved' ? 'Approved' : draft ? 'Private draft' : 'Private event';
      const metadata = escape(join(row.event_date, publication, row.has_ended && 'Past'));
      const edit = editor && !row.has_ended
        ? ` <button class="record-link" type="button" data-client-edit="${escape(row.id)}">Propose changes</button>` : '';
      const description = row.short_description ? `<p>${escape(row.short_description)}</p>` : '';
      const archive = ['owner','admin'].includes(organization.role) && row.has_ended
        ? ` <button class="record-link" type="button" data-client-archive="${escape(row.id)}">Archive</button>` : '';
      const publish = ['owner','admin'].includes(organization.role) && !row.has_ended && row.status === 'active'
        && row.event_date && state.clientEditorWork?.websites.some(site => site.status === 'active')
        ? ` <button class="record-link" type="button" data-client-publish="${escape(row.id)}">Publish to website</button>` : '';
      return `<li id="client-event-${escape(row.id)}" tabindex="-1">
        <button class="record-link" type="button" data-client-event="${escape(row.id)}">${title}</button><br>
        <span class="count">${metadata}</span>${edit}${publish}${archive}${description}</li>`;
    }).join('')}</ul>`;
  } catch (error) {
    if (!request.signal.aborted) status.textContent = error.code === 'PGRST202'
      ? 'Event browsing is waiting for the TVTT Core migration.' : 'Could not load events.';
  } finally {
    if (state.clientEventRequest === request) more.disabled = false;
  }
}

function renderClientEditorWork(result) {
  const status = $('client-editor-work-status');
  if (result?.error || !result?.data) {
    status.textContent = result?.error?.code === 'PGRST202'
      ? 'Review tasks and publishing are waiting for the TVTT Core migration.' : 'Could not load review tasks.';
    return;
  }
  const work = result.data;
  state.clientEditorWork = work;
  const activeWebsite = work.websites.some(site => site.status === 'active');
  status.textContent = activeWebsite ? (work.reviews.length ? '' : 'Nothing needs review.')
    : 'Publishing is available once TVTT activates an organization website.';
  if (!work.reviews.length) return;
  $('client-editor-checklist').innerHTML = `<ul>${work.reviews.map(review => {
    const title = escape(review.name);
    const event = state.clientEvents.some(row => row.id === review.id)
      ? `<a href="#client-event-${escape(review.id)}">${title}</a>` : `<strong>${title}</strong>`;
    const tasks = review.tasks.map(task => escape(join(label(task.type), label(task.status)))).join(', ');
    const checks = review.checks.length ? `<ul>${review.checks.map(check => `<li>${escape(check)}</li>`).join('')}</ul>` : '';
    return `<li>${event}${tasks ? `<p class="count">${tasks}</p>` : ''}${checks}</li>`;
  }).join('')}</ul>`;
}

async function archiveClientEvent(organization, button) {
  const entry = state.clientEvents.find(row => row.id === button.dataset.clientArchive);
  if (!entry?.has_ended || !window.confirm(`Archive ${entry.name}?`)) return;
  button.disabled = true;
  const { error } = await state.client.rpc('archive_control_room_client_event', {
    target_organization: organization.id, target_event: entry.id, expected_updated_at: entry.updated_at,
  });
  if (selectedClientOrganization()?.id !== organization.id) return;
  const status = $('client-edit-status');
  status.textContent = error?.message || 'Event archived.';
  status.classList.toggle('error', Boolean(error));
  if (!error) void loadClientEvents(organization);
  else button.disabled = false;
}

function clearWorkspace() {
  research.reset();
  resetCsvExport();
  state.csvList = null;
  stopMediaThumbnails?.();
  stopMediaThumbnails = undefined;
  pendingMediaChanges.clear();
  pendingSceneConfirmations.clear();
  state.scenePublications = {};
  state.sceneNotice = null;
  $('scene-publication').value = '';
  mediaChangeMessage('');
  $('artist-events').close();
  $('artist-events-content').replaceChildren();
  for (const close of relatedRecordEditors.values()) close(true);
  unifiedEditor.reset();
  state.request?.abort();
  state.request = null;
  publisher.reset();
  clientPublisher.reset();
  state.data = null;
  state.administratorStatus = 'checking';
  state.memberships = null;
  state.clientOrganizations = null;
  state.organizationAccessFailed = false;
  state.scope = '';
  state.queue = 'upcoming';
  state.tableSort.clear();
  state.screen = 'dashboard';
  state.limit = tableLimit;
  state.inspectedEvent = null;
  state.inspectedAsset = null;
  state.canDetachRelationships = false;
  state.returnScreen = null;
  state.returnEvent = null;
  state.recordRefresh = null;
  state.eventSection = 'overview';
  state.assetReturnEvent = null;
  state.editorReturnEvent = null;
  $('event-tabs').hidden = true;
  clearEventDraft();
  $('inspector').close();
  $('inspector-title').textContent = '';
  $('inspector-subtitle').textContent = '';
  $('inspector-content').replaceChildren();
  $('results').replaceChildren();
  $('account').open = false;
  $('account-email').textContent = '';
  $('account-organizations').replaceChildren();
  $('account-membership-status').hidden = true;
  $('client-organization').replaceChildren();
  $('client-title').textContent = '';
  $('client-role').textContent = '';
  $('client-status').textContent = '';
  $('client-status').hidden = true;
  state.clientEventRequest?.abort();
  clientWorkspace.reset();
  directoryProfiles.reset();
  clientEventDetails.reset();
  state.clientEditorWork = null;
  state.clientEvents = [];
  $('client-event-list').replaceChildren();
  $('client-edit-status').textContent = '';
  $('membership-editor').reset();
  $('membership-tools').open = false;
  state.accessDirectoryRequest?.abort();
  state.accessDirectoryRequest = null;
  $('access-directory').replaceChildren();
  $('access-directory').hidden = true;
  $('access-directory-status').textContent = '';
  $('display-name-notice').textContent = '';
  closeDisplayNameEditor();
  replaceOptions($('membership-organization'), [option('', 'Choose an organization')], '');
  resetMembershipEditor();
  $('client').replaceChildren(option('', 'All clients'));
  $('search').value = '';
  $('filter').replaceChildren();
  $('sort').replaceChildren();
  $('include-past').checked = false;
  $('include-cancelled').checked = false;
  $('include-past-items').checked = false;
  $('include-inactive-sites').checked = false;
  $('venue-region').replaceChildren();
  $('venue-local').checked = false;
  $('workspace-status').hidden = true;
  records.reset();
}

function authScreen(message, { form = false, retry = false, error = false, account = false, heading } = {}) {
  $('workspace').hidden = true;
  $('client-workspace').hidden = true;
  $('gate').hidden = false;
  $('gate-copy').hidden = account;
  $('access-heading').textContent = heading ?? (account ? 'Checking your access' : 'Sign in to Control Room');
  $('account').hidden = !account;
  $('user-login').hidden = Boolean(state.user);
  const confirmMagic = form && Boolean(magicSignIn);
  $('confirm-magic-sign-in').hidden = !confirmMagic;
  $('sign-in').hidden = !form || confirmMagic;
  $('forgot-password-link').hidden = account || confirmMagic;
  $('retry-auth').hidden = !retry;
  $('auth-status').textContent = message;
  $('auth-status').classList.toggle('error', error);
  if (account) renderAccount();
}

async function applySession(session, force = false) {
  const user = session?.user || null;
  if (user && magicSignIn) {
    $('magic-link-notice').hidden = magicSignIn.session?.user?.id === user.id;
    magicSignIn = undefined;
  }
  if (state.user?.id !== user?.id) myAccount.close();
  if (!force && state.user && state.user.id === user?.id && state.platformAdmin) {
    state.user = user;
    renderAccount();
    return;
  }
  const sameUser = Boolean(user && state.user?.id === user.id);
  const previousOrganization = sameUser ? $('client-organization').value : '';
  const generation = ++state.generation;
  clearWorkspace();
  state.user = user;
  state.platformAdmin = false;
  if (!user) {
    $('magic-link-notice').hidden = true;
    if (magicSignIn) authScreen('Only continue if you requested this sign-in email.', { form: true });
    else if (magicSignIn === null) authScreen('This sign-in link is incomplete. Request a new one below.', { form: true, error: true });
    else authScreen(accountCompletion ?? 'Use your existing TVTT Core account.', { form: true });
    return;
  }
  accountCompletion = undefined;
  authScreen('Checking your Control Room access…', { account: true });
  try {
    const allowed = await isAdministrator(state.client, user.id);
    if (generation !== state.generation) return;
    if (!allowed) {
      state.administratorStatus = 'denied';
      const { data, error } = await state.client.rpc('my_control_room_organizations');
      if (generation !== state.generation) return;
      if (error?.code === 'PGRST202') {
        state.organizationAccessFailed = true;
        authScreen('You’re signed in. Contact Cambria if you need help accessing your organization.',
          { account: true, retry: true, heading: 'Organization access pending' });
        return;
      }
      if (error || !Array.isArray(data)) throw new Error('We couldn’t check your organization access. Please try again.');
      state.clientOrganizations = data;
      if (!data.length) {
        authScreen('You’re signed in, but this account has no active organization access. Contact Cambria if you’re expecting access.',
          { account: true, retry: true, heading: 'Organization access pending' });
        return;
      }
      replaceOptions($('client-organization'), data.map(row => option(row.id, row.name)), previousOrganization);
      $('client-switcher').hidden = data.length === 1;
      $('gate').hidden = true;
      $('client-workspace').hidden = false;
      renderClientOrganization();
      if (!previousOrganization) $('client-title').focus();
      return;
    }
    state.platformAdmin = true;
    state.administratorStatus = 'verified';
    $('gate').hidden = true;
    $('workspace').hidden = false;
    await refreshData();
  } catch (error) {
    if (generation !== state.generation) return;
    if (state.administratorStatus === 'checking') state.administratorStatus = 'unavailable';
    else state.organizationAccessFailed = true;
    authScreen(error.message, { error: true, retry: true, account: true, heading: 'Access check unavailable' });
  }
}

async function start() {
  authScreen('Connecting to TVTT Core…', { account: Boolean(state.user) });
  try {
    if (!state.client) {
      const connection = await connect();
      state.client = connection.client;
      state.assetBaseUrls = connection.assetBaseUrls;
      state.imageUpload = connection.imageUpload;
      state.projectRef = connection.projectRef;
      state.localSetup = connection.localSetup;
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

function membershipMessage(message, error = false) {
  $('membership-status').textContent = message;
  $('membership-status').classList.toggle('error', error);
}

function setMembershipBusy(busy) {
  $('membership-lookup-fields').disabled = busy;
  $('lookup-membership').disabled = busy;
  $('membership-edit-fields').disabled = busy;
}

function resetMembershipEditor() {
  state.membershipLookup = null;
  setMembershipBusy(false);
  $('membership-edit-fields').hidden = true;
  membershipMessage('');
}

async function lookupMembership(saved = false) {
  if (!state.platformAdmin || !$('membership-editor').reportValidity()) return;
  const organization = $('membership-organization').value;
  const user = $('membership-user').value.toLowerCase();
  resetMembershipEditor();
  if (user === state.user.id) {
    membershipMessage('You cannot edit your own membership.', true);
    return;
  }
  const lookup = { organization, user, updatedAt: null };
  state.membershipLookup = lookup;
  setMembershipBusy(true);
  membershipMessage('Looking up membership…');
  try {
    const { data, error } = await readMembership(organization, user);
    if (state.membershipLookup !== lookup) return;
    if (error) throw error;
    lookup.updatedAt = data?.updated_at ?? null;
    $('membership-role').value = data?.role ?? 'viewer';
    $('membership-state').value = data?.status ?? 'active';
    $('membership-edit-fields').hidden = false;
    membershipMessage(saved ? 'Membership saved.' : data ? 'Membership found.' : 'No membership found. Save to assign this existing Auth account.');
  } catch {
    if (state.membershipLookup === lookup) membershipMessage(saved
      ? 'Membership saved, but it could not be reloaded. Look it up again before editing.'
      : 'Could not look up membership. Try again.', true);
  } finally {
    if (state.membershipLookup === lookup) setMembershipBusy(false);
  }
}

function readMembership(organization, user) {
  return state.client.from('organization_memberships').select('role,status,updated_at')
    .eq('organization_id', organization).eq('user_id', user).maybeSingle();
}

function writeMembership({ organization, user, updatedAt }, role, status) {
  return state.client.rpc('save_control_room_membership', {
    target_organization: organization,
    target_user: user,
    membership_role: role,
    membership_status: status,
    expected_updated_at: updatedAt,
  });
}

function membershipSaveError(error) {
  if (['22023', '40001', '42501'].includes(error.code)) return error.message;
  if (error.code === 'PGRST202') return 'Membership editing is waiting for the TVTT Core database migration.';
  return 'Could not confirm the save. Reload the membership before retrying.';
}

async function saveMembership() {
  const lookup = state.membershipLookup;
  if (!state.platformAdmin || !lookup || $('membership-edit-fields').hidden || $('membership-edit-fields').disabled) return;
  setMembershipBusy(true);
  membershipMessage('Saving membership…');
  try {
    const { error } = await writeMembership(lookup, $('membership-role').value, $('membership-state').value);
    if (state.membershipLookup !== lookup) return;
    if (error) throw error;
    setMembershipBusy(false);
    await lookupMembership(true);
    if (state.screen === 'access') void loadAccessDirectory();
  } catch (error) {
    if (state.membershipLookup !== lookup) return;
    if (!['22023', '42501', 'PGRST202'].includes(error.code)) {
      $('membership-edit-fields').hidden = true;
    }
    membershipMessage(membershipSaveError(error), true);
  } finally {
    if (state.membershipLookup === lookup) setMembershipBusy(false);
  }
}

async function readAccessRows(query, signal) {
  const rows = [];
  const pageSize = 250;
  while (true) {
    const { data, error, count } = await query().range(rows.length, rows.length + pageSize - 1).abortSignal(signal);
    if (error) throw error;
    rows.push(...data);
    if (!data.length || (count === null ? data.length < pageSize : rows.length >= count)) return rows;
  }
}

function accessDisplayName(value) {
  return value?.trim() || 'No display name';
}

function accessOptions(id, value) {
  return Array.from($(id).options).map(item =>
    `<option value="${escape(item.value)}"${item.value === value ? ' selected' : ''}>${escape(item.text)}</option>`).join('');
}

function renderAccessDirectory(memberships, administrators, accounts, profiles) {
  const accountsById = new Map(accounts.map(account => [account.id, account]));
  const namesById = new Map(profiles.map(profile => [profile.id, profile.display_name]));
  const assigned = new Set([...memberships, ...administrators].map(row => row.user_id));
  const unassigned = accounts.filter(account => !assigned.has(account.id));
  const memberCell = row => {
    const account = accountsById.get(row.user_id);
    const name = namesById.get(row.user_id);
    const email = account?.email ? `<small class="count">${escape(account.email)}</small>` : '';
    const original = name == null ? '' : ` data-profile-name="${escape(name)}"`;
    return `<td data-profile-user="${escape(row.user_id)}"${original}>
      <strong data-display-name>${escape(accessDisplayName(name))}</strong>${email}<small class="count">${escape(row.user_id)}</small>
      <button class="record-link" type="button" data-edit-display-name>Edit name</button></td>`;
  };
  const unassignedRows = unassigned.map(account => `<tr>
    ${memberCell({ user_id: account.id })}<td>Unassigned</td><td>—</td><td>${escape(account.account_status)}</td>
    <td>${account.account_status === 'Confirmed' ? `<button type="button" data-assign-auth="${escape(account.id)}">Assign access</button>` : ''}</td></tr>`);
  const platformRows = administrators.map(row => `<tr>${memberCell(row)}<td>All organizations</td>
    <td>Platform administrator</td><td>Granted</td><td></td></tr>`);
  const memberRows = memberships.sort((a, b) => accessDisplayName(namesById.get(a.user_id)).localeCompare(accessDisplayName(namesById.get(b.user_id)))
    || (a.organizations?.name ?? '').localeCompare(b.organizations?.name ?? '')).map(row => {
    const organization = row.organizations?.name ?? row.organization_id;
    const displayName = accessDisplayName(namesById.get(row.user_id));
    const self = row.user_id === state.user.id;
    const context = escape(`${displayName} at ${organization}`);
    return `<tr data-user="${escape(row.user_id)}" data-organization="${escape(row.organization_id)}"
      data-updated-at="${escape(row.updated_at)}">
      ${memberCell(row)}<td>${escape(organization)}</td>
      <td>${self ? badge(row.role) : `<select data-membership-role aria-label="Role for ${context}">${accessOptions('membership-role', row.role)}</select>`}</td>
      <td>${self ? badge(row.status) : `<select data-membership-status aria-label="Status for ${context}">${accessOptions('membership-state', row.status)}</select>`}</td>
      <td>${self ? 'Your membership' : `<button type="button" data-save-membership disabled>Save</button>
        <p class="access-row-status count" role="status"></p>`}</td></tr>`;
  });
  const directory = $('access-directory');
  directory.innerHTML = `<table aria-label="Authorized users and organization memberships"><thead><tr>
    ${['Display name', 'Organization', 'Role', 'Status'].map((title, column) => sortHeader(title, column)).join('')}
    <th scope="col">Actions</th></tr></thead>
    ${[unassignedRows, platformRows, memberRows].filter(rows => rows.length)
      .map(rows => `<tbody>${rows.join('')}</tbody>`).join('')}</table>`;
  const selectedText = cell => cell.querySelector('select')?.selectedOptions[0]?.text || cell.textContent.trim();
  bindTableSort(directory.querySelector('table'), [
    cell => cell.querySelector('[data-display-name]').textContent, selectedText, selectedText, selectedText,
  ]);
  directory.hidden = !assigned.size && !unassigned.length;
  return { count: assigned.size + unassigned.length, needsAssignment: unassigned.filter(account => account.account_status === 'Confirmed').length };
}

async function loadAccessDirectory() {
  if (!state.platformAdmin) return;
  state.accessDirectoryRequest?.abort();
  const request = new AbortController();
  state.accessDirectoryRequest = request;
  const status = $('access-directory-status');
  status.classList.remove('error');
  status.textContent = 'Loading authorized users…';
  try {
    const [memberships, administrators, authAccounts, profiles] = await Promise.all([
      readAccessRows(() => state.client.from('organization_memberships')
        .select('organization_id,user_id,role,status,updated_at,organizations(name)', { count: 'exact' }).order('id'), request.signal),
      readAccessRows(() => state.client.from('platform_admins').select('user_id', { count: 'exact' }).order('user_id'), request.signal),
      readAccessRows(() => state.client.rpc('list_control_room_auth_accounts', {}, { count: 'exact' }), request.signal)
        .then(rows => ({ rows }), error => ({ error })),
      readAccessRows(() => state.client.from('profiles').select('id,display_name', { count: 'exact' }).order('id'), request.signal),
    ]);
    if (request.signal.aborted) return;
    const { count, needsAssignment } = renderAccessDirectory(memberships, administrators, authAccounts.rows ?? [], profiles);
    const summary = `${count} ${count === 1 ? 'account' : 'accounts'}`;
    status.textContent = authAccounts.error ? `${summary} in TVTT Core. ${authAccounts.error.code === 'PGRST202'
      ? 'Auth account discovery is waiting for the database migration.' : 'Could not load Supabase Auth accounts.'}`
      : `${summary} · ${needsAssignment} need assignment`;
  } catch {
    if (request.signal.aborted) return;
    status.classList.add('error');
    status.textContent = 'Could not load authorized users. Try Refresh.';
  } finally {
    if (state.accessDirectoryRequest === request) state.accessDirectoryRequest = null;
  }
}

function closeDisplayNameEditor() {
  state.displayNameEdit = null;
  $('edit-display-name').close();
  $('edit-display-name-form').reset();
  $('edit-display-name-account').textContent = '';
  $('display-name-error').textContent = '';
  $('display-name-value').disabled = $('save-display-name').disabled = $('cancel-display-name').disabled = false;
}

function openDisplayNameEditor(button) {
  if (!state.platformAdmin) return;
  const cell = button.closest('[data-profile-user]');
  state.displayNameEdit = { user: cell.dataset.profileUser, expected: cell.dataset.profileName ?? null };
  $('edit-display-name-account').textContent = cell.querySelector('.count').textContent;
  $('display-name-value').value = state.displayNameEdit.expected ?? '';
  $('display-name-error').textContent = '';
  $('display-name-notice').textContent = '';
  $('edit-display-name').showModal();
  $('display-name-value').focus();
}

async function saveDisplayName(event) {
  event.preventDefault();
  const edit = state.displayNameEdit;
  if (!state.platformAdmin || !edit || $('save-display-name').disabled) return;
  const name = $('display-name-value').value.trim();
  $('display-name-value').disabled = $('save-display-name').disabled = $('cancel-display-name').disabled = true;
  $('display-name-error').textContent = '';
  try {
    const { data, error } = await state.client.rpc('save_control_room_display_name', {
      target_user: edit.user, new_display_name: name, expected_display_name: edit.expected,
    });
    if (state.displayNameEdit !== edit) return;
    if (error) throw error;
    for (const cell of $('access-directory').querySelectorAll('[data-profile-user]')) {
      if (cell.dataset.profileUser !== edit.user) continue;
      if (data === null) delete cell.dataset.profileName;
      else cell.dataset.profileName = data;
      const displayName = accessDisplayName(data);
      cell.querySelector('[data-display-name]').textContent = displayName;
      const row = cell.closest('tr');
      const context = `${displayName} at ${row.cells[1].textContent}`;
      row.querySelector('[data-membership-role]')?.setAttribute('aria-label', `Role for ${context}`);
      row.querySelector('[data-membership-status]')?.setAttribute('aria-label', `Status for ${context}`);
    }
    closeDisplayNameEditor();
    $('display-name-notice').textContent = data === null ? 'Display name cleared.' : 'Display name saved.';
  } catch (error) {
    if (state.displayNameEdit !== edit) return;
    $('display-name-error').textContent = ['40001', '22023', '42501'].includes(error.code) ? error.message
      : error.code === 'PGRST202' ? 'Display name editing is waiting for the TVTT Core migration.'
      : 'Could not confirm the save. Try again.';
  } finally {
    if (state.displayNameEdit === edit) {
      $('display-name-value').disabled = $('save-display-name').disabled = $('cancel-display-name').disabled = false;
    }
  }
}

async function saveAccessRow(button) {
  if (!state.platformAdmin || button.disabled) return;
  const row = button.closest('tr');
  const role = row.querySelector('[data-membership-role]');
  const status = row.querySelector('[data-membership-status]');
  const message = row.querySelector('.access-row-status');
  const { organization, user, updatedAt } = row.dataset;
  button.disabled = role.disabled = status.disabled = true;
  message.classList.remove('error');
  message.textContent = 'Saving…';
  let requiresRefresh = false;
  try {
    const { error } = await writeMembership({ organization, user, updatedAt }, role.value, status.value);
    if (error) throw error;
    requiresRefresh = true;
    if (!row.isConnected) return;
    const result = await readMembership(organization, user);
    if (result.error || !result.data) {
      message.textContent = 'Saved. Refresh to reload this row.';
      return;
    }
    row.dataset.updatedAt = result.data.updated_at;
    role.value = result.data.role;
    status.value = result.data.status;
    requiresRefresh = false;
    message.textContent = 'Saved.';
  } catch (error) {
    requiresRefresh = !['22023', '42501', 'PGRST202'].includes(error.code);
    message.classList.add('error');
    message.textContent = requiresRefresh ? 'Refresh to reload this membership before saving again.' : membershipSaveError(error);
    button.disabled = requiresRefresh;
  } finally {
    role.disabled = status.disabled = requiresRefresh;
  }
}

async function refreshData() {
  if (!state.platformAdmin) return;
  state.request?.abort();
  const controller = new AbortController();
  state.request = controller;
  state.organizationAccessFailed = false;
  $('refresh').disabled = true;
  workspaceStatus('Loading TVTT Core records…');
  render();
  renderAccount();
  try {
    const [raw, canDetachRelationships, memberships, scenePublications] = await Promise.all([
      readWorkspace(state.client, controller.signal), supportsRelationshipDetach(state.client),
      readAccountMemberships(state.client, state.user.id, controller.signal).catch(() => null),
      Promise.all(sceneRegistries.map(async registry => {
        try {
          const pages = await readScenePublications(state.client, registry, controller.signal);
          return [registry, { pages }];
        } catch (error) {
          return [registry, { error: error.message || 'Scene publication status is unavailable.' }];
        }
      })).then(Object.fromEntries),
    ]);
    if (controller.signal.aborted) return;
    state.data = buildWorkspace(raw);
    state.scenePublications = scenePublications;
    state.canDetachRelationships = canDetachRelationships;
    state.memberships = memberships && new Map(memberships.map(row => [row.organization_id, row]));
    const clients = state.data.organizations.filter(row => row.organization_type !== 'studio')
      .sort((a, b) => a.name.localeCompare(b.name));
    replaceOptions($('client'), [option('', 'All clients'), ...clients.map(row =>
      option(row.id, row.status === 'active' ? row.name : join(row.name, label(row.status))))], state.scope);
    state.scope = $('client').value;
    const organizationPicker = $('membership-organization');
    const selectedOrganization = organizationPicker.value;
    const accessOrganizations = [...state.data.organizations].sort((a, b) => a.name.localeCompare(b.name));
    replaceOptions(organizationPicker, [option('', 'Choose an organization'), ...accessOrganizations.map(row =>
      option(row.id, join(row.name, label(row.management_mode), row.status !== 'active' && label(row.status))))], selectedOrganization);
    if (organizationPicker.value !== selectedOrganization) resetMembershipEditor();
    workspaceStatus('');
    render();
    renderAccount();
  } catch (error) {
    if (controller.signal.aborted) return;
    workspaceStatus(state.data ? `${error.message} Showing the last successful load.` : error.message, true);
    state.organizationAccessFailed = true;
    controller.abort();
    render();
    renderAccount();
  } finally {
    if (state.request === controller) {
      state.request = null;
      $('refresh').disabled = false;
    }
  }
}

const named = (row, field = 'name') => row[field] || '';
const field = (title, render, sortValue, compare) => ({ title, render, sortValue, compare });
const mediaStatuses = recordTypes.assets.fields.find(field => field.key === 'status').choices;
const tableSortKey = () => state.screen === 'dashboard' ? `dashboard:${state.queue}` : state.screen;
const eventGenreNames = (scope, id) => eventGenreIds(scope, id)
  .map(genreId => scope.genreById.get(genreId)?.name).filter(Boolean).sort((a, b) => a.localeCompare(b));

function eventsTable(scope) {
  const venue = row => venueLabel(scope.venueById.get(row.venue_id));
  return [
    field('Event', row => eventButton(row) + (row.frequency ? ` <small>↻ ${text(label(row.frequency))}</small>` : ''), row => row.name),
    field('Date', row => text(row.event_date), row => Date.parse(row.event_date)),
    field('Venue', row => text(venue(row)), venue),
    field('Booking', row => badge(row.status), row => row.status),
    field('Global approval', row => badge(row.publication_status), row => row.publication_status),
    field('Verification', row => badge(row.verification_status), row => row.verification_status),
  ];
}

function mediaControl(asset, field, choices) {
  const description = field === 'status' ? 'Status' : 'Release';
  const options = choices.map(([value, title, unavailable]) =>
    `<option value="${escape(value)}" ${value === asset[field] ? 'selected' : ''} ${unavailable ? 'disabled' : ''}>${escape(title)}</option>`);
  return `<select data-media-change="${field}" data-asset-id="${escape(asset.id)}"
    aria-label="${description} for ${escape(asset.title)}" ${pendingMediaChanges.has(asset.id) ? 'disabled' : ''}>${options.join('')}</select>`;
}

function mediaReleaseControl(asset) {
  const current = asset.publication_status || '';
  const choices = [[current, label(current)]];
  if (current === 'published') choices.push(['unpublish', 'Unpublish']);
  else choices.push(['publish', 'Publish', asset.status !== 'ready']);
  const publicFile = current === 'published' && (mediaPublicUrl(state.client, asset) ||
    (!asset.storage_bucket && httpUrl(asset.external_url)));
  return mediaControl(asset, 'publication_status', choices) +
    (publicFile ? `<div>${link(publicFile, 'Public URL')}</div>` : '');
}

function mediaChangeMessage(message, error = false) {
  const feedback = $('media-change-status');
  feedback.textContent = message;
  feedback.classList.toggle('error', error);
  feedback.hidden = !message || state.screen !== 'media';
}

async function changeMedia(control) {
  const field = control.dataset.mediaChange;
  const value = control.value;
  const asset = state.data?.assetById.get(control.dataset.assetId);
  if (!state.platformAdmin || state.screen !== 'media' || !asset || pendingMediaChanges.has(asset.id)) return;
  control.value = asset[field] || '';
  const changesStatus = field === 'status';
  if (changesStatus ? !mediaStatuses.includes(value) || value === asset.status : !['publish', 'unpublish'].includes(value)) return;
  if (value === 'publish' && !confirm(`Publish “${asset.title}”? Anyone with the file URL can open it. This asset can appear wherever it is already linked and approved for display.`)) return;
  if (value === 'unpublish' && !confirm(`Unpublish “${asset.title}” from future feeds and exports? Its existing public URL will still work.`)) return;
  const request = {};
  pendingMediaChanges.set(asset.id, request);
  const client = state.client;
  const table = control.closest('.table-wrap');
  const scrollLeft = table.scrollLeft;
  for (const select of control.closest('tr').querySelectorAll('[data-media-change]')) select.disabled = true;
  mediaChangeMessage(`Saving ${asset.title}…`);
  try {
    const saved = changesStatus ? await saveMediaStatus(client, asset, value) : await saveMediaRelease(client, asset, value);
    if (pendingMediaChanges.get(asset.id) !== request) return;
    const current = state.data?.assetById.get(asset.id);
    if (current && current.updated_at === asset.updated_at) Object.assign(current, saved);
    if (state.request) void refreshData();
    const message = changesStatus ? `Status set to ${label(saved.status)}.` :
      value === 'publish' ? 'Published. The public URL is available in Media.' : 'Unpublished. The existing public file URL still works.';
    mediaChangeMessage(`${asset.title} · ${message}`);
  } catch (error) {
    if (pendingMediaChanges.get(asset.id) === request) mediaChangeMessage(error.message || 'The Media change could not be saved.', true);
  } finally {
    if (pendingMediaChanges.get(asset.id) === request) {
      pendingMediaChanges.delete(asset.id);
      if (state.screen === 'media') {
        const restoreFocus = document.activeElement === document.body || document.activeElement === control;
        render();
        const replacement = $('results').querySelector(`[data-media-change="${field}"][data-asset-id="${CSS.escape(asset.id)}"]`);
        if (replacement) {
          replacement.closest('.table-wrap').scrollLeft = scrollLeft;
          if (restoreFocus) replacement.focus({ preventScroll: true });
        }
      }
    }
  }
}

function publishingTable(scope, includeEventDate = false) {
  const event = row => scope.eventById.get(row.event_id);
  const site = row => scope.websiteById.get(row.website_id);
  return [
    field('Event', row => eventButton(event(row), row.title_override), row => row.title_override || event(row)?.name),
    ...(includeEventDate ? [field('Event date', row => text(event(row)?.event_date), row => Date.parse(event(row)?.event_date))] : []),
    field('Website', row => text(site(row)?.name), row => site(row)?.name),
    field('Global approval', row => badge(event(row)?.publication_status), row => event(row)?.publication_status),
    field('Website approval', row => badge(row.status), row => row.status),
    field('Publish time', row => text(clock(row.publish_at, site(row)?.default_timezone)), row => Date.parse(row.publish_at)),
    field('Featured', row => text(row.is_featured ? 'Yes' : 'No'), row => Number(Boolean(row.is_featured))),
  ];
}

const taskPriorityOrder = new Map(recordTypes.tasks.fields.find(item => item.key === 'priority').choices.map((value, index) => [value, index]));
const taskFields = [
  field('Task', row => manageButton('tasks', row, row.title), row => row.title),
  field('Type', row => escape(label(row.task_type)), row => row.task_type),
  field('Status', row => badge(row.status), row => row.status),
  field('Priority', row => badge(row.priority), row => taskPriorityOrder.get(row.priority)),
  field('Due', row => text(clock(row.due_at)), row => Date.parse(row.due_at)),
];
const taskFieldsFor = scope => [...taskFields, field('Event', row => eventButton(scope.eventById.get(row.event_id)),
  row => scope.eventById.get(row.event_id)?.name)];

function orderedTableRows(rows, fields, sort) {
  const selected = fields[sort?.column];
  return selected?.sortValue ? sortTableRows(rows, selected.sortValue, sort.direction, selected.compare) : rows;
}

function table(title, rows, fields, emptyMessage, sort) {
  if (!rows.length) return `<p class="empty">${escape(emptyMessage)}</p>`;
  const headers = fields.map((col, index) => col.sortValue
    ? sortHeader(escape(col.title), index, sort) : `<th scope="col">${escape(col.title)}</th>`).join('');
  const data = rows.slice(0, state.limit).map(row =>
    `<tr>${fields.map(col => `<td>${col.render(row)}</td>`).join('')}</tr>`).join('');
  const shown = Math.min(state.limit, rows.length);
  return `<div class="table-heading"><h2 id="table-title">${escape(title)}</h2><span class="count" role="status">${shown} of ${rows.length}</span></div>
    <div class="table-wrap" role="region" aria-labelledby="table-title" tabindex="0">
      <table aria-labelledby="table-title"><thead><tr>${headers}</tr></thead><tbody>${data}</tbody></table>
    </div>${shown < rows.length ? '<p class="table-heading"><button type="button" id="show-more">Show more</button></p>' : ''}`;
}

function scenePublicationCell(registry, row) {
  const page = state.scenePublications[registry]?.pages?.get(row.id);
  const url = sceneDirectoryUrl(registry, page?.slug);
  if (!url) return '—';
  const key = `${registry}:${row.id}`;
  return `<div class="actions scene-directory-actions">
    <a href="${escape(url)}" target="_blank" rel="noopener noreferrer" data-scene-page="${escape(row.id)}"
      aria-label="Open Scene page for ${escape(row.name)}">Open Scene page</a>
    ${badge(page.published ? 'published' : 'pending')}
    ${!page.published && (row.activity_status === 'active' ||
      (registry === 'artists' && ['inactive', 'hiatus', 'disbanded'].includes(row.activity_status))) ? `<button type="button" data-confirm-scene="${escape(row.id)}"
      aria-label="Confirm published for ${escape(row.name)}" ${pendingSceneConfirmations.has(key) ? 'disabled' : ''}>
      Confirm published</button>` : ''}
  </div>`;
}

function updateScenePublication(registry, id, settings) {
  if (!state.platformAdmin) return;
  const pages = state.scenePublications[registry]?.pages;
  if (settings.included) pages?.set(id, { slug: settings.slug, published: settings.published });
  else pages?.delete(id);
  if (state.request) void refreshData();
}

async function confirmScenePage(button) {
  const registry = state.screen;
  if (!state.platformAdmin || !sceneRegistries.includes(registry)) return;
  const id = button.dataset.confirmScene;
  const page = state.scenePublications[registry]?.pages?.get(id);
  const url = sceneDirectoryUrl(registry, page?.slug);
  const key = `${registry}:${id}`;
  if (!url || page.published || pendingSceneConfirmations.has(key) || !confirm(`Is the generated page available at ${url}?`)) return;
  const generation = state.generation;
  pendingSceneConfirmations.add(key);
  button.disabled = true;
  const scroll = button.closest('.table-wrap').scrollLeft;
  state.sceneNotice = { registry, message: 'Confirming publication…' };
  renderScenePublicationStatus();
  try {
    const settings = await confirmScenePublication(state.client, registry, id, page.slug);
    if (generation !== state.generation) return;
    updateScenePublication(registry, id, settings);
    state.sceneNotice = { registry, message: 'Page confirmed published.' };
  } catch (error) {
    if (generation === state.generation) {
      state.sceneNotice = { registry, message: error.message || 'The page could not be confirmed.', error: true };
    }
  } finally {
    if (generation === state.generation) {
      pendingSceneConfirmations.delete(key);
      if (state.screen === registry) {
        const restoreFocus = document.activeElement === document.body || document.activeElement === button;
        render();
        const table = $('results').querySelector('.table-wrap');
        if (table) table.scrollLeft = scroll;
        if (restoreFocus) ($('results').querySelector(`[data-scene-page="${CSS.escape(id)}"]`) || $('scene-publication'))
          .focus({ preventScroll: true });
      }
    }
  }
}

function renderScenePublicationStatus() {
  const registry = state.screen;
  const directoryView = sceneRegistries.includes(registry);
  const settings = state.scenePublications[registry];
  const notice = state.sceneNotice?.registry === registry ? state.sceneNotice : null;
  const feedback = $('scene-publication-status');
  $('scene-publication-label').hidden = !directoryView;
  $('scene-publication').disabled = !settings?.pages;
  feedback.textContent = notice?.message || settings?.error || '';
  feedback.classList.toggle('error', notice ? Boolean(notice.error) : Boolean(settings?.error));
  feedback.hidden = !directoryView || !feedback.textContent;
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
  if (state.queue === 'publications') columns = publishingTable(scope, true);
  if (state.queue === 'tasks') columns = taskFieldsFor(scope);
  if (state.queue === 'scheduled') columns = [
    field('Event', row => eventButton(row.event), row => row.event.name),
    field('Announcement', row => text(row.reason), row => row.reason),
    field('Scheduled time', row => text(clock(row.at, row.timezone)), row => Date.parse(row.at)),
  ];
  const sort = state.tableSort.get(tableSortKey());
  return `<div class="queue-grid" role="group" aria-label="Operational queues">${buttons}</div>
    ${descriptions[state.queue] ? `<p class="count">${descriptions[state.queue]}</p>` : ''}
    ${table(queueNames[state.queue], orderedTableRows(queues[state.queue], columns, sort), columns, 'No records in this queue.', sort)}`;
}

function recordList(scope) {
  switch (state.screen) {
    case 'events': return {
      rows: scope.events,
      columns: [...eventsTable(scope), field('Genres', row => text(eventGenreNames(scope, row.id).join(' · ')), row => eventGenreNames(scope, row.id).join(' · '))],
      date: row => row.event_date, status: row => row.status,
      search: row => join(row.name, row.event_date, row.frequency && 'recurring', row.frequency, venueLabel(scope.venueById.get(row.venue_id)),
        ...eventGenreNames(scope, row.id),
        ...(scope.lineupByEvent.get(row.id) || []).map(link => scope.artistById.get(link.artist_id)?.name),
        ...(scope.toursByEvent.get(row.id) || []).map(link => scope.tourById.get(link.tour_id)?.name)),
    };
    case 'publishing': return {
      rows: scope.event_publications, columns: publishingTable(scope), date: row => row.publish_at,
      status: row => row.status, name: row => row.title_override || scope.eventById.get(row.event_id)?.name || '',
      search: row => join(row.title_override, scope.eventById.get(row.event_id)?.name, scope.websiteById.get(row.website_id)?.name),
    };
    case 'websites': return {
      rows: scope.websites.filter(row => row.status === 'active' || $('include-inactive-sites').checked),
      status: row => row.status,
      search: row => join(row.name, scope.organizationById.get(row.organization_id)?.name, row.slug, row.website_url),
      columns: [
        field('Website', row => manageButton('websites', row, row.name), row => row.name),
        field('Client', row => text(scope.organizationById.get(row.organization_id)?.name), row => scope.organizationById.get(row.organization_id)?.name),
        field('Status', row => badge(row.status), row => row.status),
        field('URL', row => link(row.website_url, row.website_url) || '—', row => row.website_url),
      ],
    };
    case 'media': return {
      rows: scope.assets, name: row => row.title, status: row => row.status,
      search: row => join(row.title, label(row.asset_type), row.promo_need, row.download_scope),
      columns: [
        field('Preview', mediaThumbnail),
        field('Title', row => `<button type="button" class="record-link" data-view-asset="${escape(row.id)}">${text(row.title)}</button>`, row => row.title),
        field('Type', row => escape(label(row.asset_type)), row => row.asset_type),
        field('Status', row => mediaControl(row, 'status', mediaStatuses.map(value => [value, label(value)])), row => row.status),
        field('Release', mediaReleaseControl, row => row.publication_status),
        field('Street team', row => text(row.include_in_street_team_downloads ? label(row.download_scope || 'included') : '—'), row => row.include_in_street_team_downloads ? row.download_scope || 'included' : null),
        field('Events', row => (scope.eventsByAsset.get(row.id) || []).map(link =>
          eventButton(scope.eventById.get(link.event_id))).join(' · ') || '—', row => scope.eventsByAsset.get(row.id)?.length || 0),
      ],
    };
    case 'genres': {
      const parentName = row => scope.genreById.get(row.parent_genre_id)?.name;
      return {
        rows: scope.genres,
        search: row => join(row.name, row.slug, parentName(row), row.description),
        columns: [
          field('Genre', row => manageButton('genres', row, row.name), row => row.name),
          field('Parent genre', row => text(parentName(row)), parentName),
          field('Slug', row => text(row.slug), row => row.slug),
        ],
      };
    }
    case 'tours': return {
      rows: scope.tours, date: row => row.start_date, status: row => row.status,
      columns: [
        field('Tour', row => manageButton('tours', row, row.name), row => row.name), field('Start', row => text(row.start_date), row => row.start_date),
        field('End', row => text(row.end_date), row => row.end_date), field('Status', row => badge(row.status), row => row.status),
        field('Publication', row => badge(row.publication_status), row => row.publication_status),
      ],
    };
    case 'tasks': return {
      rows: scope.tasks, name: row => row.title, date: row => row.due_at, status: row => row.status,
      search: row => join(row.title, label(row.task_type), label(row.priority), scope.eventById.get(row.event_id)?.name),
      columns: taskFieldsFor(scope),
    };
    default: {
      const status = row => row.activity_status || row.directory_status;
      const type = row => row.artist_type || row.venue_type || row.promoter_type;
      return {
        rows: scope[state.screen], status,
        search: row => join(row.name, row.city, row.region, row.region_name, row.market, label(type(row))),
        columns: [
          field('Name', row => manageButton(state.screen, row, row.name), row => row.name,
            state.screen === 'artists' ? compareArtistNames : undefined),
          field('Location', row => text(join(row.city, row.region)), row => join(row.city, row.region)),
          field('Type', row => escape(label(type(row))), type), field('Status', row => badge(status(row)), status),
          ...(state.screen === 'artists' ? [field('Events', row => {
            const count = scope.appearancesByArtist.get(row.id)?.length || 0;
            return count ? `<button type="button" class="record-link" data-artist-events="${escape(row.id)}"
              aria-label="View events for ${escape(row.name)}">${count} ${count === 1 ? 'event' : 'events'}</button>` : '—';
          }, row => scope.appearancesByArtist.get(row.id)?.length || 0)] : []),
          ...(sceneRegistries.includes(state.screen) ? [field('Scene directory', row => scenePublicationCell(state.screen, row))] : []),
          field('Links', row => [link(row.website_url, 'Website'), link(row.instagram_url, 'Instagram'),
            link(row.facebook_url, 'Facebook'), link(row.tiktok_url, 'TikTok'), link(row.spotify_url, 'Spotify')].filter(Boolean).join(' · ') || '—'),
        ],
      };
    }
  }
}

function venueRegion(venue) {
  const region = venue.region?.trim().toLowerCase() || venue.region_name?.trim().toLowerCase() || '';
  return region === 'id' ? 'idaho' : region;
}

function isTvttLocalVenue(venue) {
  return venue.is_local === true || venue.market?.trim().toLowerCase() === 'treasure valley'
    || venueRegion(venue) === 'idaho' || venue.region_name?.trim().toLowerCase() === 'idaho';
}

function renderList(scope) {
  const { rows: records, columns, status, date, name = named, search = name } = recordList(scope);
  const datedTable = datedScreens[state.screen];
  const includePast = $(state.screen === 'events' ? 'include-past' : 'include-past-items').checked;
  const now = new Date();
  const hideCancelled = state.screen === 'events' && !$('include-cancelled').checked;
  const rows = datedTable ? records.filter(row => (!hideCancelled || row.status !== 'cancelled')
    && (includePast || !isHistoricalRecord(datedTable, row, scope, now))) : records;
  const filter = $('filter');
  const sort = $('sort');
  $('filter-label').hidden = !status;
  if (status) {
    const statuses = [...new Set(rows.map(status).filter(Boolean))].sort();
    replaceOptions(filter, [option('', 'All statuses'), ...statuses.map(value => option(value, label(value)))], filter.value);
  }
  const sortOptions = [option('name', 'Name A–Z'), option('name-desc', 'Name Z–A')];
  if (date) sortOptions.unshift(option('date', 'Date ascending'), option('date-desc', 'Date descending'));
  const activeColumn = state.tableSort.get(tableSortKey());
  if (activeColumn) sortOptions.push(option('column', 'Table column'));
  replaceOptions(sort, sortOptions, activeColumn ? 'column' : sort.value);
  const venues = state.screen === 'venues';
  const artists = state.screen === 'artists';
  const region = $('venue-region');
  if (venues) {
    const names = new Map();
    for (const row of rows) {
      const key = venueRegion(row);
      const name = row.region_name?.trim();
      if (key && (name || !names.has(key))) names.set(key, name || row.region.trim());
    }
    const regions = [...names].sort((a, b) => a[1].localeCompare(b[1]));
    replaceOptions(region, [option('', 'All regions'), ...regions.map(([key, name]) => option(key, name))], region.value);
  }
  const localVenuesOnly = venues && $('venue-local').checked;
  const scenePages = state.scenePublications[state.screen]?.pages;
  const sceneFilter = scenePages && $('scene-publication').value;
  const terms = $('search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = rows.filter(row => (!status || !filter.value || status(row) === filter.value)
    && (!venues || !region.value || venueRegion(row) === region.value)
    && (!localVenuesOnly || isTvttLocalVenue(row))
    && (!sceneFilter || scenePages.get(row.id)?.published === (sceneFilter === 'published'))
    && terms.every(term => search(row).toLowerCase().includes(term)));
  filtered.sort((a, b) => {
    const aName = name(a) || '';
    const bName = name(b) || '';
    if (date && sort.value.startsWith('date')) {
      if (!date(a) || !date(b)) return byDate(date(a), date(b)) || aName.localeCompare(bName);
      const comparison = sort.value === 'date-desc' ? byDate(date(b), date(a)) : byDate(date(a), date(b));
      return comparison || aName.localeCompare(bName);
    }
    const comparison = artists ? compareArtistNames(aName, bName) : aName.localeCompare(bName);
    return sort.value === 'name-desc' ? -comparison : comparison;
  });
  const managed = managedScreens[state.screen];
  const actions = managed ? [field('Actions', row => manageButton(managed[0], row, name(row), true))] : [];
  const headingSort = activeColumn ?? (artists
    ? { column: 0, direction: sort.value === 'name-desc' ? 'descending' : 'ascending' } : undefined);
  const clientPriority = artists || venues ? row => {
    const owner = scope.organizationById.get(row.organization_id);
    if (owner?.status !== 'active' || owner.organization_type === 'studio') return 2;
    return owner.id === state.scope ? 0 : 1;
  } : undefined;
  const fields = [...columns, ...actions];
  const ordered = orderedTableRows(filtered, fields, headingSort);
  const displayed = clientPriority ? [...ordered].sort((a, b) => clientPriority(a) - clientPriority(b)) : ordered;
  if (state.platformAdmin && exportableTables.has(state.screen)) {
    state.csvList = { table: state.screen, scope, clientId: state.scope, ids: displayed.map(row => row.id) };
    $('export-list').disabled = !displayed.length || Boolean(state.csvJob);
  }
  return table(screenInfo[state.screen][0], displayed, fields, 'No records match these filters.', headingSort);
}

function csvStatus(message, error = false) {
  const status = $('csv-status');
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle('error', error);
}

function resetCsvExport() {
  state.csvJob?.abort();
  state.csvJob = null;
  csvStatus('');
}

async function exportList() {
  const list = state.csvList;
  if (!state.platformAdmin || !list?.ids.length || state.csvJob) return;
  const controller = new AbortController();
  state.csvJob = controller;
  const button = $('export-list');
  button.disabled = true;
  csvStatus('Preparing CSV…');
  try {
    const csv = await buildRecordExport(state.client, list, controller.signal);
    if (controller.signal.aborted) return;
    downloadRecordExport(list.table, csv);
    csvStatus(`CSV download started for ${list.ids.length.toLocaleString()} ${list.ids.length === 1 ? 'record' : 'records'}.`);
  } catch (error) {
    if (!controller.signal.aborted) csvStatus(`Could not export CSV. ${error.message}`, true);
  } finally {
    if (state.csvJob === controller) {
      state.csvJob = null;
      button.disabled = !state.csvList?.ids.length;
    }
  }
}

function render() {
  stopMediaThumbnails?.();
  stopMediaThumbnails = undefined;
  const [title, description] = screenInfo[state.screen];
  renderScenePublicationStatus();
  $('media-change-status').hidden = state.screen !== 'media' || !$('media-change-status').textContent;
  $('screen-title').textContent = title;
  $('screen-description').textContent = description;
  for (const button of $('navigation').querySelectorAll('button')) {
    if (button.dataset.screen === state.screen) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  const managing = state.screen === 'records';
  const managingAccess = state.screen === 'access';
  const reviewing = state.screen === 'submissions';
  void publisher.show(state);
  const researching = state.screen === 'research';
  const editingMusic = state.screen === 'music';
  $('research-workbench').hidden = !researching;
  $('admin-submissions').hidden = !reviewing;
  $('client').disabled = !state.data || managing || managingAccess;
  const managed = managedScreens[state.screen];
  $('new-screen-record').hidden = !managed;
  if (managed) $('new-screen-record').textContent = `New ${managed[1]}`;
  $('back-to-screen').hidden = !managing || !state.returnScreen;
  if (managing && state.returnScreen) {
    $('back-to-screen').textContent = state.returnEvent ? 'Back to event' : `Back to ${screenInfo[state.returnScreen][0]}`;
  }
  $('controls').hidden = !state.data || state.screen === 'dashboard' || managing || managingAccess || reviewing || researching || editingMusic;
  if (state.csvList && (state.csvList.table !== state.screen || state.csvList.clientId !== state.scope)) resetCsvExport();
  state.csvList = null;
  $('export-list').hidden = !state.platformAdmin || !exportableTables.has(state.screen);
  $('records').hidden = !managing;
  $('results').hidden = managing || managingAccess || reviewing || researching || editingMusic;
  $('access-management').hidden = !managingAccess;
  $('past-label').hidden = $('cancelled-label').hidden = state.screen !== 'events';
  $('past-items-label').hidden = state.screen === 'events' || !datedScreens[state.screen];
  $('past-items-caption').textContent = state.screen === 'media' ? 'Include past and archived items' : 'Include past items';
  $('inactive-sites-label').hidden = state.screen !== 'websites';
  $('venue-region-label').hidden = $('venue-local-label').hidden = state.screen !== 'venues';
  if (!state.data || managing || managingAccess || reviewing || researching || editingMusic) return;
  const scope = inClientScope(state.data, state.scope);
  $('results').innerHTML = state.screen === 'dashboard' ? renderDashboard(scope) : renderList(scope);
  if (state.screen === 'media') {
    stopMediaThumbnails = loadMediaThumbnails($('results'), id => scope.assetById.get(id), state.client, assetBase);
  }
}

function detailFields(fields) {
  const rows = fields.filter(([, value]) => value && value !== '—');
  return rows.length ? `<dl>${rows.map(([title, value]) =>
    `<dt>${escape(title)}</dt><dd>${escape(value)}</dd>`).join('')}</dl>` : '';
}

function detailList(title, items, actions = '', actionsFirst = false) {
  const records = items.length ? `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>` : '<p>No records linked.</p>';
  return `<section><h3>${escape(title)}</h3>${actionsFirst ? actions + records : records + actions}</section>`;
}

function eventEditButton(table, name, recordId) {
  if (!state.platformAdmin) return '';
  return ` <button type="button" class="${recordId ? 'record-link' : ''}" data-event-editor="${table}"
    ${recordId ? `data-editor-id="${escape(recordId)}" aria-label="Edit ${escape(name)}"` : ''}>${recordId ? 'Edit' : escape(name)}</button>`;
}

function eventDetachButton(table, id, name) {
  if (!state.platformAdmin || !state.canDetachRelationships) return '';
  return ` <button type="button" class="record-link" data-detach-relationship="${table}"
    data-related-id="${escape(id)}" aria-label="Remove ${escape(name)} from event">Remove from event</button>`;
}

function assetCard(asset, association) {
  if (!asset) return 'Asset unavailable';
  const description = join(label(asset.status), label(association?.usage_role),
    association?.is_primary && 'Primary');
  return `<div class="asset-card" data-preview-asset="${escape(asset.id)}">
    <a class="asset-preview" target="_blank" rel="noopener noreferrer" hidden><img width="74" height="99" loading="lazy" referrerpolicy="no-referrer" alt="${escape(asset.alt_text || asset.title)}"></a>
    <div><strong>${text(asset.title)}</strong> <span class="count">${text(description)}</span>
      ${association && state.platformAdmin ? `<div class="actions">
        <button type="button" class="record-link" data-view-asset="${escape(asset.id)}">View asset</button>
        ${eventDetachButton('event_assets', asset.id, asset.title)}
      </div>` : ''}</div>
  </div>`;
}

function assetBase(asset) {
  const organization = state.data?.organizationById.get(asset.organization_id);
  if (organization && Object.hasOwn(state.assetBaseUrls || {}, organization.slug)) return state.assetBaseUrls[organization.slug];
  const siteUrls = new Set((state.data?.websites || []).filter(site => site.organization_id === asset.organization_id)
    .map(site => httpUrl(site.website_url)).filter(url => url.startsWith('https:')).map(url => new URL(url).origin));
  return siteUrls.size === 1 ? [...siteUrls][0] : '';
}

async function loadAssetThumbnails(container) {
  const workspace = state.data;
  const client = state.client;
  for (const card of container.querySelectorAll('[data-preview-asset]')) {
    if (card.dataset.previewStarted) continue;
    card.dataset.previewStarted = 'true';
    const asset = workspace?.assetById.get(card.dataset.previewAsset);
    if (!asset) continue;
    const preview = card.querySelector('.asset-preview');
    const image = preview.querySelector('img');
    const { urls, storageImage } = assetImageCandidates(asset, assetBase(asset));
    let checkedStorage = false;
    async function showNext() {
      let url = urls.shift();
      if (!url && !checkedStorage) {
        checkedStorage = true;
        if (storageImage) url = await assetStoragePreview(client, asset).catch(() => '');
      }
      if (!card.isConnected) return;
      if (!url) {
        preview.hidden = true;
        preview.removeAttribute('href');
        return;
      }
      preview.href = url;
      preview.hidden = false;
      image.src = url;
    }
    image.addEventListener('error', () => void showNext());
    void showNext();
  }
}

function eventPanel(section, content) {
  return `<div id="event-panel-${section}" role="tabpanel" aria-labelledby="event-tab-${section}"
    tabindex="0" hidden>${content}</div>`;
}

function switchEventSection(section, focus = false) {
  const panel = $(`event-panel-${section}`);
  if (!panel) return;
  state.eventSection = section;
  for (const tab of $('event-tabs').querySelectorAll('[data-event-tab]')) {
    const selected = tab.dataset.eventTab === section;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !selected;
    if (selected && focus) tab.focus();
  }
  $('inspector-content').scrollTop = 0;
  if (section === 'media') void loadAssetThumbnails(panel);
}

function openArtistEvents(id) {
  if (!state.platformAdmin || !state.data?.artistById.has(id)) return;
  const data = state.data;
  const artist = data.artistById.get(id);
  const now = new Date();
  const rows = (data.appearancesByArtist.get(id) ?? []).flatMap(appearance => {
    const event = data.eventById.get(appearance.event_id);
    return event ? [{ event, appearance, past: isHistoricalRecord('events', event, data, now) }] : [];
  }).sort((a, b) => Number(a.past) - Number(b.past) || (a.past
    ? byDate(b.event.event_date, a.event.event_date) : byDate(a.event.event_date, b.event.event_date)));
  $('artist-events-title').textContent = `Events for ${artist.name}`;
  const content = $('artist-events-content');
  content.innerHTML = rows.length ? `<div class="table-wrap" tabindex="0">
    <table aria-labelledby="artist-events-title"><thead><tr>
    ${['Event', 'Date', 'Booking', 'Artist appearance'].map((title, column) => sortHeader(title, column)).join('')}</tr></thead>
    ${[rows.filter(row => !row.past), rows.filter(row => row.past)].filter(group => group.length).map(group =>
      `<tbody>${group.map(({ event, appearance }) => `<tr><td>${eventButton(event)}</td><td>${text(event.event_date)}</td>
      <td>${badge(event.status)}</td><td>${badge(appearance.appearance_status)}</td></tr>`).join('')}</tbody>`).join('')}</table></div>`
    : '<p>No linked events found.</p>';
  if (rows.length) {
    const cellText = cell => cell.textContent.trim();
    bindTableSort(content.querySelector('table'), [cellText, cell => Date.parse(cellText(cell)), cellText, cellText]);
  }
  $('artist-events').showModal();
}

function openEvent(id, message = '', section = state.inspectedEvent === id ? state.eventSection : 'overview') {
  const data = state.data;
  const event = data?.eventById.get(id);
  if (!event) return;
  state.inspectedEvent = id;
  state.inspectedAsset = null;
  state.assetReturnEvent = null;
  clearEventDraft();
  $('event-tabs').hidden = false;
  $('edit-event').hidden = !state.platformAdmin;
  $('manage-inspected').hidden = !state.platformAdmin;
  const venue = data.venueById.get(event.venue_id);
  const timezone = event.timezone || venue?.timezone || undefined;
  $('inspector-title').textContent = event.name;
  $('inspector-subtitle').textContent = join(event.event_date, venueLabel(venue));
  const lineup = [...(data.lineupByEvent.get(id) || [])]
    .sort((a, b) => (a.billing_order ?? Infinity) - (b.billing_order ?? Infinity))
    .map(row => {
      const name = data.artistById.get(row.artist_id)?.name || 'lineup entry';
      return directoryLink('artists', row.artist_id, name) + ' · ' + escape(join(label(row.role), label(row.appearance_status),
        row.announcement_at && `Announces ${clock(row.announcement_at, timezone)}`))
        + eventEditButton('event_artists', name, row.id) + eventDetachButton('event_artists', row.artist_id, name);
    });
  const tickets = [...(data.ticketsByEvent.get(id) || [])].sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
    .map((row, index) => {
      const name = row.label || row.provider || `Ticket link ${index + 1}`;
      const summary = join(link(row.url, name) || text(name), escape(label(row.status)), row.is_public ? 'Public' : 'Private',
        row.sale_start_at && escape(`Sale starts ${clock(row.sale_start_at, timezone)}`),
        row.sale_end_at && escape(`Sale ends ${clock(row.sale_end_at, timezone)}`));
      const edit = state.platformAdmin ? ` <button class="record-link" type="button" data-ticket="${escape(row.id)}"
        aria-label="Edit ticket link ${index + 1}">Edit</button>` : '';
      return summary + edit;
    });
  const publications = (data.publicationsByEvent.get(id) || []).map(row => {
    const site = data.websiteById.get(row.website_id);
    return escape(join(site?.name, label(row.status), row.title_override && `Title: ${row.title_override}`,
      row.is_featured && 'Featured', row.publish_at && clock(row.publish_at, site?.default_timezone),
      row.unpublish_at && `Unpublishes ${clock(row.unpublish_at, site?.default_timezone)}`))
      + eventEditButton('event_publications', site?.name || 'website destination', row.id);
  });
  const assets = (data.assetsByEvent.get(id) || []).map(row => assetCard(data.assetById.get(row.asset_id), row));
  const genres = (data.genresByEvent.get(id) || []).map(row => {
    const name = data.genreById.get(row.genre_id)?.name || 'genre';
    return escape(name) + eventDetachButton('event_genres', row.genre_id, name);
  });
  const directGenreIds = new Set((data.genresByEvent.get(id) ?? []).map(row => row.genre_id));
  const inheritedGenres = eventGenreIds(data, id).filter(genreId => !directGenreIds.has(genreId))
    .map(genreId => data.genreById.get(genreId)?.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
  const promoters = (data.promotersByEvent.get(id) || []).map(row => {
    const name = data.promoterById.get(row.promoter_id)?.name || 'promoter';
    return directoryLink('promoters', row.promoter_id, name) + ' · ' + escape(label(row.role))
      + eventDetachButton('event_promoters', row.promoter_id, name);
  });
  const tours = (data.toursByEvent.get(id) || []).map(row => {
    const name = data.tourById.get(row.tour_id)?.name || 'tour';
    return escape(join(name, row.is_primary && 'Primary tour')) + eventDetachButton('event_tours', row.tour_id, name);
  });
  const overview = `<section><h3>Event details</h3>
    ${state.platformAdmin && event.frequency ? '<div class="actions detail-actions"><button type="button" data-cancel-series>Cancel entire series</button></div>' : ''}
    ${venue ? `<p>Venue ${directoryLink('venues', venue.id, venueLabel(venue))}</p>` : ''}${detailFields([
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
  ])}${httpUrl(event.info_url) ? `<p>${link(event.info_url, 'Event information')}</p>` : ''}</section>`;
  const lineupPanel = detailList('Lineup', lineup,
    `<div class="detail-actions">${eventEditButton('event_artists', 'Add artist to lineup')}</div>`, true)
    + detailList('Event-specific genres', genres, `<div class="detail-actions">${eventEditButton('event_genres', 'Add genre')}</div>`, true)
    + (inheritedGenres.length ? detailList('Genres from lineup', inheritedGenres.map(escape)) : '')
    + detailList('Promoters', promoters, `<div class="detail-actions">${eventEditButton('event_promoters', 'Add promoter')}</div>`, true)
    + detailList('Tours', tours, `<div class="detail-actions">${eventEditButton('event_tours', 'Add tour')}</div>`, true);
  const ticketPanel = detailList('Tickets', tickets, state.platformAdmin
    ? '<div class="detail-actions"><button id="add-ticket" type="button">Add ticket link</button></div>' : '', true);
  const publishingPanel = detailList('Website destinations', publications,
    `<div class="detail-actions">${eventEditButton('event_publications', 'Add website destination')}</div>`, true);
  const mediaPanel = detailList('Promotional assets', assets, state.platformAdmin
    ? `<div class="actions detail-actions">
        <button id="upload-asset" type="button" class="primary">Upload asset</button>
        <button id="attach-asset" type="button">Attach existing</button>
        ${event.organization_id ? '<button id="review-event-artwork" type="button">Review or replace artwork</button>' : ''}
        ${assets.length && !state.canDetachRelationships && state.localSetup ? '<button id="setup-detach" type="button">Enable attachment removal</button>' : ''}
      </div>` : '', true);
  const notesPanel = `<section><h3>Notes and tasks</h3><div class="actions detail-actions">
      ${eventEditButton('internal_notes', 'Add note')}${eventEditButton('tasks', 'Add task')}
    </div></section>`;
  $('inspector-content').innerHTML = `${message ? `<p class="save-status" role="status">${escape(message)}</p>` : ''}
    ${eventPanel('overview', overview)}${eventPanel('lineup', lineupPanel)}${eventPanel('tickets', ticketPanel)}
    ${eventPanel('media', mediaPanel)}${eventPanel('publishing', publishingPanel)}${eventPanel('notes', notesPanel)}`;
  switchEventSection(section);
  if (!$('inspector').open) $('inspector').showModal();
}

function openAsset(id, returnEvent = null) {
  const asset = state.data?.assetById.get(id);
  if (!asset) return;
  state.inspectedEvent = null;
  state.inspectedAsset = id;
  state.assetReturnEvent = returnEvent;
  $('event-tabs').hidden = true;
  $('edit-event').hidden = true;
  $('manage-inspected').hidden = !state.platformAdmin;
  $('inspector-title').textContent = asset.title;
  $('inspector-subtitle').textContent = join(label(asset.asset_type), label(asset.status), label(asset.publication_status));
  const linked = (state.data.eventsByAsset.get(id) || []).map(row => eventButton(state.data.eventById.get(row.event_id)));
  $('inspector-content').innerHTML = (returnEvent ? '<button id="back-to-event-media" type="button">Back to event media</button>' : '')
    + assetPreviewPanel() + detailList('Linked events', linked);
  if (!$('inspector').open) $('inspector').showModal();
  mountAssetPreview($('inspector-content').querySelector('[data-media-file]'), state.client, asset, assetBase(asset));
}

function openManagement(table, id, mode, context = null, researchDraft = null) {
  if (!state.platformAdmin) return;
  if (table === 'events' && (mode === 'new' || mode === 'edit')) {
    launchEventEditor(id);
    return;
  }
  if ($('inspector').open) {
    if (!canLeaveEventEdit()) return;
    $('inspector').close();
  }
  if (state.screen !== 'records') state.returnScreen = state.screen;
  state.returnEvent = context?.value || null;
  state.screen = 'records';
  render();
  const entry = mode ? {
    mode, exit: returnFromRecords, organizationId: researchDraft ? researchDraft.scope : context ? context.organizationId : state.scope,
    label: context ? eventEditors[table] : researchDraft ? managedScreens[table]?.[1] : managedScreens[state.returnScreen]?.[1],
    ...(researchDraft && { researchDraft, initialValues: { name: researchDraft.target.name, ...researchDraft.values } }),
  } : {};
  void records.show(table, id ? { id } : undefined, context, '', entry);
  $('screen-title').focus();
}

function openRelatedRecord(table, { organizationId = state.scope, name = '', onCreated } = {}) {
  const meta = recordTypes[table];
  if (!state.platformAdmin || !meta || meta.readOnly) return;
  const specialNames = { organizations: 'organization', event_publications: 'website destination' };
  const recordName = specialNames[table] || meta.label.toLowerCase().replace(/s$/, '');
  const dialog = document.createElement('dialog');
  dialog.className = 'related-record-dialog';
  dialog.setAttribute('aria-label', `Add new ${recordName}`);
  dialog.innerHTML = `<header><h2>Add new ${escape(recordName)}</h2><button type="button">Close</button></header><div class="related-record-body"></div>`;
  const editor = createRecordsWorkspace(dialog.querySelector('.related-record-body'), {
    getClient: () => state.platformAdmin && state.client,
    getScope: () => organizationId,
    canDetach: () => false,
    onChange: () => {},
    onEventEdit: launchEventEditor,
    onCreateRelated: openRelatedRecord,
  });
  function close(force = false) {
    if (!force && !editor.canLeave()) return;
    editor.reset();
    relatedRecordEditors.delete(dialog);
    dialog.close();
    dialog.remove();
  }
  dialog.querySelector('button').addEventListener('click', () => close());
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  relatedRecordEditors.set(dialog, close);
  document.body.append(dialog);
  dialog.showModal();
  const initialValues = ['name', 'title'].includes(meta.title) ? { [meta.title]: name } : {};
  void editor.show(table, undefined, null, '', {
    mode: 'new', exit: () => close(true), label: recordName, organizationId, initialValues,
    onCreated(row, displayName) {
      close(true);
      onCreated?.(row, displayName);
      state.recordRefresh = refreshData();
    },
  });
}

function returnFromRecords() {
  if (!state.returnScreen) return;
  const eventId = state.returnEvent;
  state.screen = state.returnScreen;
  state.returnScreen = null;
  state.returnEvent = null;
  records.reset();
  render();
  $('screen-title').focus();
  if (eventId && state.data?.eventById.has(eventId)) {
    openEvent(eventId);
    const generation = state.generation;
    void state.recordRefresh?.then(() => {
      if (state.generation === generation && state.inspectedEvent === eventId
          && $('inspector').open && !state.eventDraft) openEvent(eventId);
    });
  }
}

function launchEventEditor(id, action) {
  if (!state.platformAdmin) return;
  const inspector = $('inspector');
  if (inspector.open && !canLeaveEventEdit()) return;
  state.editorReturnEvent = inspector.open && state.inspectedEvent === id ? id : null;
  if (inspector.open) inspector.close();
  void unifiedEditor.open(id, action);
}

function canLeaveEventEdit() {
  return !state.eventDraft?.saving
    && (!state.eventDraft?.dirty || confirm('Discard unsaved event changes?'));
}


async function saveInspectorDraft(form, draft, save, message, focusId) {
  const status = form.querySelector('.save-status');
  draft.saving = true;
  form.querySelector('fieldset').disabled = true;
  form.querySelectorAll('button').forEach(button => { button.disabled = true; });
  $('close-inspector').disabled = true;
  status.textContent = 'Saving changes…';
  status.classList.remove('error');
  try {
    await save();
    if (state.eventDraft !== draft) return;
    state.request?.abort();
    render();
    openEvent(draft.event.id, message);
    $(focusId)?.focus();
  } catch (error) {
    if (state.eventDraft === draft) {
      status.textContent = error.message;
      status.classList.add('error');
    }
  } finally {
    draft.saving = false;
    form.querySelector('fieldset').disabled = false;
    form.querySelectorAll('button').forEach(button => { button.disabled = false; });
    $('close-inspector').disabled = false;
  }
}

const ticketStatuses = ['available', 'coming_soon', 'sold_out', 'sales_ended', 'inactive', 'unknown'];

function beginTicketEdit(ticketId) {
  const event = state.data?.eventById.get(state.inspectedEvent);
  if (!event || !state.platformAdmin) return;
  const links = state.data.ticketsByEvent.get(event.id) || [];
  const ticket = ticketId ? links.find(row => row.id === ticketId) :
    { id: crypto.randomUUID(), updated_at: null, status: 'available', is_public: false };
  if (!ticket) return;
  const draft = { event, dirty: false, saving: false };
  state.eventDraft = draft;
  $('edit-event').hidden = true;
  $('event-tabs').hidden = true;
  $('inspector-content').innerHTML = `<h3>${ticketId ? 'Edit ticket link' : 'Add ticket link'}</h3>
    <p id="ticket-notice">Public links can appear on approved websites when ticket sales are open.</p>
    <form id="ticket-edit" aria-describedby="ticket-notice">
      <fieldset class="event-fields">
        <label class="full-field">Ticket URL<input name="url" type="url" required value="${escape(ticket.url)}"></label>
        <label>Label<input name="label" type="text" value="${escape(ticket.label)}"></label>
        <label>Availability<select name="status">${ticketStatuses.map(value =>
          `<option value="${value}" ${ticket.status === value ? 'selected' : ''}>${label(value)}</option>`).join('')}</select></label>
        <label class="checkbox full-field"><input name="is_public" type="checkbox" ${ticket.is_public ? 'checked' : ''}> Show on approved websites</label>
      </fieldset>
      <div class="actions"><button class="primary" type="submit">Save ticket link</button>
        <button id="cancel-ticket" type="button">Cancel</button></div>
      <p class="save-status" role="status" aria-live="polite"></p>
    </form>`;
  const form = $('ticket-edit');
  form.addEventListener('input', () => { draft.dirty = true; });
  $('cancel-ticket').addEventListener('click', () => {
    if (canLeaveEventEdit()) {
      openEvent(event.id);
      $('add-ticket')?.focus();
    }
  });
  form.addEventListener('submit', async submission => {
    submission.preventDefault();
    if (state.eventDraft !== draft || draft.saving || !state.platformAdmin) return;
    const values = new FormData(form);
    const url = httpUrl(values.get('url').trim());
    if (!url) {
      const status = form.querySelector('.save-status');
      status.textContent = 'Enter a ticket URL starting with https:// or http://.';
      status.classList.add('error');
      return;
    }
    const changes = { url, label: values.get('label').trim() || null, status: values.get('status'), is_public: values.has('is_public') };
    await saveInspectorDraft(form, draft, async () => {
      const saved = await saveTicketLink(state.client, event.id, ticket, changes);
      if (state.eventDraft !== draft) return;
      const current = state.data.ticketsByEvent.get(event.id) || [];
      state.data.ticketsByEvent.set(event.id, [...current.filter(row => row.id !== saved.id), saved]);
    }, 'Ticket link saved to TVTT Core.', 'add-ticket');
  });
  form.elements.url.focus();
}

$('inspector-content').addEventListener('click', event => {
  if (event.target.closest('[data-cancel-series]')) {
    launchEventEditor(state.inspectedEvent, 'cancel-series');
    return;
  }
  const profile = event.target.closest('[data-directory-record]');
  if (profile) {
    void directoryProfiles.open(profile.dataset.directoryTable, profile.dataset.directoryRecord, { admin: true });
    return;
  }
  if (event.target.closest('#review-event-artwork')) {
    const record = state.data?.eventById.get(state.inspectedEvent);
    if (state.platformAdmin && record?.organization_id && canLeaveEventEdit()) {
      $('inspector').close();
      state.screen = 'submissions';
      state.scope = record.organization_id;
      $('client').value = state.scope;
      render();
      void clientWorkspace.loadAdmin(state.scope).then(() => clientWorkspace.openEvent(record.id, state.scope, 'media'));
    }
    return;
  }
  const button = event.target.closest('button');
  if (button?.id === 'add-ticket' || button?.dataset.ticket) beginTicketEdit(button.dataset.ticket);
  if (button?.id === 'attach-asset' || button?.id === 'upload-asset') beginAssetEdit(button.id);
  if (button?.dataset.viewAsset) openAsset(button.dataset.viewAsset, state.inspectedEvent);
  if (button?.id === 'back-to-event-media' && state.assetReturnEvent) {
    openEvent(state.assetReturnEvent, '', 'media');
    $('event-tab-media').focus();
  }
  if (button?.id === 'setup-detach') void showAttachmentSetup();
  if (button?.dataset.detachRelationship) beginEventDetach(button.dataset.detachRelationship, button.dataset.relatedId);
  if (button?.dataset.eventEditor && state.inspectedEvent && eventEditors[button.dataset.eventEditor]) {
    const current = state.data.eventById.get(state.inspectedEvent);
    if (current) {
      if (button.dataset.eventEditor === 'event_tours') {
        launchEventEditor(current.id, 'tours');
        return;
      }
      const target = button.dataset.editorId;
      openManagement(button.dataset.eventEditor, target, target ? 'edit' : 'new', {
        key: 'event_id', value: current.id, name: current.name, parent: 'events', organizationId: current.organization_id,
      });
    }
  }
  if (button?.dataset.event) openEvent(button.dataset.event);
});

const detachMigrationPath = './supabase/proposals/001_detach_relationship.sql';

async function showAttachmentSetup() {
  const eventId = state.inspectedEvent;
  if (!eventId || !state.platformAdmin || state.canDetachRelationships) return;
  $('event-tabs').hidden = true;
  $('edit-event').hidden = true;
  $('manage-inspected').hidden = true;
  const editor = `https://supabase.com/dashboard/project/${state.projectRef}/sql/new`;
  const content = $('inspector-content');
  content.innerHTML = `<section class="attachment-setup" aria-labelledby="attachment-setup-title">
    <h3 id="attachment-setup-title" tabindex="-1">Enable attachment removal</h3>
    <p>A one-time setup in Supabase lets administrators remove an attachment from an event while keeping the file and its other links.</p>
    <ol>
      <li>Copy the setup SQL.</li>
      <li>Open this project's SQL Editor, paste the SQL into a new query, and click <strong>Run</strong>.</li>
      <li>Return here and click <strong>Check setup</strong>.</li>
    </ol>
    <div class="actions detail-actions">
      <button id="copy-detach-sql" class="primary" type="button" disabled>Copy setup SQL</button>
      <a class="button-link" href="${escape(editor)}" target="_blank" rel="noopener noreferrer">Open Supabase SQL Editor</a>
      <button id="check-detach-setup" type="button">Check setup</button>
      <button id="cancel-detach-setup" type="button">Back to media</button>
    </div>
    <p id="detach-setup-status" role="status">Loading setup SQL…</p>
    <details id="detach-sql-details" hidden><summary>View setup SQL</summary>
      <label for="detach-sql-source">Setup SQL</label>
      <textarea id="detach-sql-source" rows="8" readonly spellcheck="false"></textarea>
    </details>
  </section>`;
  $('attachment-setup-title').focus();
  const status = $('detach-setup-status');
  const copy = $('copy-detach-sql');
  const source = $('detach-sql-source');
  const check = $('check-detach-setup');
  function isHere() {
    return status.isConnected && $('inspector').open && state.platformAdmin && state.inspectedEvent === eventId;
  }
  $('cancel-detach-setup').addEventListener('click', () => {
    openEvent(eventId, '', 'media');
    $('setup-detach')?.focus();
  });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(source.value);
      if (isHere()) status.textContent = 'SQL copied. Open the Supabase SQL Editor and paste it into a new query.';
    } catch {
      if (!isHere()) return;
      $('detach-sql-details').open = true;
      source.focus();
      source.select();
      status.textContent = 'The SQL is selected. Press Ctrl+C to copy it.';
    }
  });
  check.addEventListener('click', async () => {
    check.disabled = true;
    status.textContent = 'Checking TVTT Core…';
    try {
      const enabled = await supportsRelationshipDetach(state.client);
      if (!isHere()) return;
      state.canDetachRelationships = enabled;
      if (enabled) {
        openEvent(eventId, 'Attachment removal is enabled.', 'media');
        $('event-tab-media').focus();
      } else {
        status.textContent = 'Attachment removal is still unavailable. Run the setup SQL in this project, then check again.';
      }
    } finally {
      check.disabled = false;
    }
  });
  try {
    const response = await fetch(detachMigrationPath, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Setup SQL unavailable');
    const sql = await response.text();
    if (!isHere()) return;
    source.value = sql;
    $('detach-sql-details').hidden = false;
    copy.disabled = false;
    if (!check.disabled) status.textContent = '';
  } catch {
    if (isHere() && !check.disabled) status.textContent = 'Could not load the setup SQL. Return to Media and try again.';
  }
}

function beginEventDetach(table, linkedId) {
  if (!state.platformAdmin || !state.canDetachRelationships || !Object.hasOwn(eventRelationships, table)) return;
  const [group, index] = eventRelationships[table];
  const [, relatedKey] = relationshipKeys[table];
  const event = state.data?.eventById.get(state.inspectedEvent);
  const related = state.data?.[index].get(linkedId);
  const row = state.data?.[group].get(event?.id)?.find(link => link[relatedKey] === linkedId);
  if (!event || !related || !row) return;
  const asset = table === 'event_assets';
  const name = related.title || related.name;
  const draft = { event, dirty: false, saving: false };
  state.eventDraft = draft;
  $('edit-event').hidden = true;
  $('event-tabs').hidden = true;
  $('inspector-content').innerHTML = `<h3>Remove ${asset ? 'asset' : 'link'} from event</h3>
    <p id="detach-explanation">Remove <strong>${escape(name)}</strong> from this event?
      ${asset ? 'The file, Media record, and other event attachments will remain.' : 'The linked record and its other associations will remain.'}</p>
    <form id="event-detach" aria-describedby="detach-explanation">
      <fieldset class="event-fields">
        <div class="actions"><button type="submit">Remove from event</button>
          <button type="button" id="cancel-detach">Cancel</button></div>
      </fieldset>
      <p class="save-status" role="status" aria-live="polite"></p>
    </form>`;
  $('cancel-detach').addEventListener('click', () => {
    openEvent(event.id);
    $(`event-tab-${state.eventSection}`).focus();
  });
  $('cancel-detach').focus();
  $('event-detach').addEventListener('submit', async submission => {
    submission.preventDefault();
    if (state.eventDraft !== draft || draft.saving || !state.platformAdmin) return;
    await saveInspectorDraft(submission.currentTarget, draft, async () => {
      await detachRecordRelationship(state.client, table, row);
      if (state.eventDraft !== draft) return;
      const current = state.data;
      current[table] = current[table].filter(link => link.event_id !== event.id || link[relatedKey] !== linkedId);
      current[group].set(event.id, (current[group].get(event.id) || []).filter(link => link[relatedKey] !== linkedId));
      if (asset) current.eventsByAsset.set(linkedId,
        (current.eventsByAsset.get(linkedId) || []).filter(link => link.event_id !== event.id));
    }, asset ? 'Asset removed from this event.' : 'Link removed from this event.', `event-tab-${state.eventSection}`);
  });
}

function clearEventDraft() {
  if (state.eventDraft?.previewUrl) URL.revokeObjectURL(state.eventDraft.previewUrl);
  state.eventDraft = null;
}

function beginAssetEdit(action) {
  const event = state.data?.eventById.get(state.inspectedEvent);
  if (!event || !state.platformAdmin) return;
  const uploads = action === 'upload-asset';
  const draft = { event, dirty: false, saving: false, upload: null };
  state.eventDraft = draft;
  $('edit-event').hidden = true;
  $('event-tabs').hidden = true;
  const fields = uploads ? `
    <label class="full-field">Asset file<input name="file" type="file" accept="${Object.keys(eventUploadExtensions).join(',')}" required></label>
    <div class="full-field" data-image-upload hidden>
      <label class="image-upload-option" hidden><input name="preserveOriginal" type="checkbox"> Preserve original quality</label>
      <p class="count" data-image-details role="status"></p>
      <img class="draft-artwork-preview" alt="Selected upload preview" hidden>
    </div>
    <label>Title<input name="title" type="text" required></label>
    <label>Artwork credit<input name="creditText" type="text"></label>
    <label>Asset type<select name="type"><option value="flyer">Flyer</option><option value="photo">Photo</option>
      <option value="logo">Logo</option><option value="social_graphic">Social graphic</option><option value="document">Document</option></select></label>`
    : `<label>Search media<input name="search" type="search"></label><label>Asset<select name="asset" required></select></label>`;
  const title = uploads ? 'Upload and attach asset' : 'Attach existing asset';
  $('inspector-content').innerHTML = `<h3>${title}</h3>
    <p id="asset-notice">${uploads ? 'Uploads stay in private storage and become reusable in Media. Export SVG files as PNG for upload.'
      : 'Search Media for an asset to link to this event.'}</p>
    <form id="asset-edit" aria-describedby="asset-notice">
      <fieldset class="event-fields">${fields}</fieldset>
      <div class="actions"><button class="primary" type="submit">${title}</button>
        <button id="cancel-asset" type="button">Cancel</button></div>
      <p class="save-status" role="status" aria-live="polite"></p>
    </form>`;
  const form = $('asset-edit');
  if (uploads) configureImageUpload(form, draft);
  else configureAssetPicker(form, event);
  form.addEventListener('input', () => { draft.dirty = true; });
  $('cancel-asset').addEventListener('click', () => {
    if (canLeaveEventEdit()) {
      openEvent(event.id);
      $(action)?.focus();
    }
  });
  form.addEventListener('submit', async submission => {
    submission.preventDefault();
    if (state.eventDraft !== draft || draft.preparing || draft.saving || !state.platformAdmin) return;
    const values = new FormData(form);
    if (uploads && !draft.upload) {
      const source = form.elements.file.files[0];
      const file = draft.image?.original === source && !form.elements.preserveOriginal.checked ? draft.image.file : source;
      const title = values.get('title').trim();
      const extension = eventUploadExtensions[file?.type];
      if (!title || !extension || !file?.size) {
        const status = form.querySelector('.save-status');
        status.textContent = 'Enter a title and select a JPEG, PNG, WebP, GIF or PDF file.';
        status.classList.add('error');
        return;
      }
      const id = crypto.randomUUID();
      draft.upload = { id, file, title, type: values.get('type'), path: `control-room/${id}.${extension}`,
        creditText: values.get('creditText').trim() };
      for (const key of ['file', 'title', 'type', 'preserveOriginal', 'creditText']) form.elements[key].disabled = true;
    }
    await saveInspectorDraft(form, draft, () => attachAssetFromForm(draft, values.get('asset')),
      'Asset attached to this event.', action);
  });
  (uploads ? form.elements.file : form.elements.search).focus();
}

function configureImageUpload(form, draft) {
  const panel = form.querySelector('[data-image-upload]');
  const preview = panel.querySelector('img');
  const details = panel.querySelector('[data-image-details]');
  const preserve = form.elements.preserveOriginal;
  const submit = form.querySelector('[type="submit"]');

  function showImage() {
    if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
    draft.previewUrl = null;
    const image = draft.image;
    preserve.closest('label').hidden = !image || image.file === image.original;
    details.textContent = image ? imageUploadDetails(image, preserve.checked) : '';
    preview.hidden = !image;
    if (image) {
      draft.previewUrl = URL.createObjectURL(preserve.checked ? image.original : image.file);
      preview.src = draft.previewUrl;
    } else preview.removeAttribute('src');
  }

  preserve.addEventListener('change', showImage);
  form.elements.file.addEventListener('change', async () => {
    const file = form.elements.file.files[0];
    preserve.checked = false;
    draft.image = null;
    showImage();
    const validImage = file?.type.startsWith('image/') && Boolean(eventUploadExtensions[file.type]) && file.size > 0;
    panel.hidden = !validImage;
    draft.preparing = submit.disabled = Boolean(validImage);
    if (!validImage) return;
    details.textContent = 'Preparing image preview…';
    const image = await prepareImageUpload(file, state.imageUpload);
    if (state.eventDraft !== draft || form.elements.file.files[0] !== file) return;
    draft.image = image;
    draft.preparing = submit.disabled = false;
    showImage();
  });
}

function configureAssetPicker(form, event) {
  const alreadyLinked = new Set((state.data.assetsByEvent.get(event.id) || []).map(row => row.asset_id));
  const assets = state.data.assets.filter(row => !alreadyLinked.has(row.id))
    .sort((a, b) => a.title.localeCompare(b.title));
  const picker = form.elements.asset;
  function showMatches() {
    const search = form.elements.search.value.trim().toLowerCase();
    const matches = assets.filter(row => join(row.title, label(row.asset_type), state.data.organizationById.get(row.organization_id)?.name)
      .toLowerCase().includes(search));
    replaceOptions(picker, [option('', matches.length ? 'Choose an asset' : 'No assets match'),
      ...matches.map(row => option(row.id, join(row.title, label(row.asset_type), state.data.organizationById.get(row.organization_id)?.name)))], picker.value);
  }
  form.elements.search.addEventListener('input', showMatches);
  showMatches();
}

async function attachAssetFromForm(draft, selectedId) {
  const event = draft.event;
  const upload = draft.upload;
  const assetId = upload?.id ?? selectedId;
  if (upload && !upload.asset) {
    upload.asset = await registerPrivateAsset(state.client, event, upload);
    if (state.eventDraft !== draft) return;
    state.data.assetById.set(assetId, upload.asset);
    if (!state.data.assets.some(row => row.id === assetId)) state.data.assets.push(upload.asset);
  }
  let link;
  try {
    link = await attachEventAsset(state.client, event.id, assetId);
  } catch (error) {
    if (upload) throw new Error('The upload is in Media. Retry here or use Attach existing to link it to this event.');
    throw error;
  }
  if (state.eventDraft !== draft) return;
  const eventLinks = state.data.assetsByEvent.get(event.id) || [];
  if (!eventLinks.some(row => row.asset_id === assetId)) state.data.assetsByEvent.set(event.id, [...eventLinks, link]);
  const assetLinks = state.data.eventsByAsset.get(assetId) || [];
  if (!assetLinks.some(row => row.event_id === event.id)) state.data.eventsByAsset.set(assetId, [...assetLinks, link]);
}

$('edit-event').addEventListener('click', () => launchEventEditor(state.inspectedEvent));
$('event-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[data-event-tab]');
  if (tab) switchEventSection(tab.dataset.eventTab, true);
});
$('event-tabs').addEventListener('keydown', event => {
  const tabs = [...$('event-tabs').querySelectorAll('[data-event-tab]')];
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  const movement = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
    ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
  if (movement === undefined) return;
  event.preventDefault();
  switchEventSection(tabs[movement].dataset.eventTab, true);
});
$('manage-inspected').addEventListener('click', () => {
  if (state.inspectedAsset) openManagement('assets', state.inspectedAsset);
  else if (state.inspectedEvent) openManagement('events', state.inspectedEvent);
});
$('close-inspector').addEventListener('click', () => {
  if (canLeaveEventEdit()) $('inspector').close();
});
$('inspector').addEventListener('cancel', event => {
  if (!canLeaveEventEdit()) event.preventDefault();
});
$('inspector').addEventListener('close', () => {
  clearEventDraft();
});
window.addEventListener('beforeunload', event => {
  if (!state.eventDraft?.dirty && !records.hasDraft() && !unifiedEditor.hasDraft() && !clientWorkspace.hasDraft() && !research.hasDraft()) return;
  event.preventDefault();
  event.returnValue = '';
});

$('sign-in').addEventListener('submit', async event => {
  event.preventDefault();
  const [signInButton, magicButton] = event.currentTarget.querySelectorAll('button');
  const magic = event.submitter === magicButton;
  const email = $('email');
  if (!state.client || state.user || signInButton.disabled || !email.reportValidity()) return;
  signInButton.disabled = magicButton.disabled = true;
  $('auth-status').textContent = magic ? 'Requesting a sign-in link…' : 'Signing in…';
  $('auth-status').classList.remove('error');
  try {
    if (magic) {
      const { error } = await state.client.auth.signInWithOtp({
        email: email.value.trim(), options: { shouldCreateUser: false, emailRedirectTo: new URL('./', import.meta.url).href },
      });
      if (error?.name === 'AuthRetryableFetchError' && error.status === 0) throw error;
      // Account, provider, and address-specific throttling errors share the same public reply.
      if (!state.user) $('auth-status').textContent = 'If this email is registered, look for a sign-in link in your inbox or spam folder.';
      return;
    }
    const { error } = await state.client.auth.signInWithPassword({
      email: email.value.trim(), password: $('password').value,
    });
    if (error) throw error;
    email.value = '';
  } catch (error) {
    const message = magic ? 'Could not reach TVTT Core. Check your connection and try again.' : error.code === 'invalid_credentials'
      ? 'Sign-in failed. Check your email and password.'
      : 'Sign-in could not be completed. Try again or check your TVTT Core account.';
    if (!state.user) authScreen(message, { form: true, error: true });
  } finally {
    $('password').value = '';
    signInButton.disabled = magicButton.disabled = false;
  }
});

$('magic-use-password').addEventListener('click', () => {
  const link = magicSignIn;
  magicSignIn = undefined;
  if (link?.session) void link.temporaryAuth.signOut({ scope: 'local' }).catch(() => {});
  authScreen('Use your existing TVTT Core account.', { form: true });
  $('email').focus();
});

$('magic-continue').addEventListener('click', async event => {
  const link = magicSignIn;
  const auth = state.client?.auth;
  const button = event.currentTarget;
  const cancel = $('magic-use-password');
  if (!link || !auth || state.user || button.disabled) return;
  button.disabled = cancel.disabled = true;
  authScreen('Signing you in…', { form: true });
  try {
    const existing = await auth.getSession();
    if (existing.error) throw existing.error;
    if (existing.data.session) {
      await applySession(existing.data.session);
      return;
    }
    if (!link.session) {
      link.temporaryAuth ??= (await connect({ temporary: true })).client.auth;
      if (magicSignIn !== link) return;
      const { data, error } = await link.temporaryAuth.verifyOtp({ type: 'magiclink', token_hash: link.tokenHash });
      if (magicSignIn !== link) {
        if (data.session) await link.temporaryAuth.signOut({ scope: 'local' });
        return;
      }
      if (error?.status === 429) {
        authScreen('Too many attempts. Wait a few minutes and try again.', { form: true, error: true });
        return;
      }
      if (error?.name === 'AuthRetryableFetchError' || error?.status >= 500) throw error;
      if (error || !data.session?.access_token) {
        magicSignIn = undefined;
        authScreen('This sign-in link is invalid, has expired, or has already been used. Request a new one below.', { form: true, error: true });
        $('email').focus();
        return;
      }
      link.session = data.session;
      link.tokenHash = null;
    }
    const current = await auth.getSession();
    if (current.error) throw current.error;
    if (current.data.session || magicSignIn !== link) {
      await link.temporaryAuth.signOut({ scope: 'local' });
      if (current.data.session) await applySession(current.data.session);
      return;
    }
    const { error } = await auth.setSession({
      access_token: link.session.access_token, refresh_token: link.session.refresh_token,
    });
    if (error) throw error;
    magicSignIn = undefined;
  } catch {
    if (magicSignIn === link) authScreen('Could not sign in with this link. Check your connection and try again.', { form: true, error: true });
  } finally {
    button.disabled = cancel.disabled = false;
  }
});

$('open-my-account').addEventListener('click', () => {
  $('account').open = false;
  myAccount.open(state.client, state.user);
});

$('sign-out').addEventListener('click', async event => {
  if (research.hasDraft() && !confirm('Sign out and discard unsaved Research Workbench changes?')) return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const { error } = await state.client.auth.signOut({ scope: 'local' });
    if (error) throw error;
    await applySession(null);
    $('email').focus();
  } catch {
    if (state.platformAdmin) workspaceStatus('Sign-out failed. Try again.', true);
    else if (!$('client-workspace').hidden) {
      $('client-status').textContent = 'Sign-out failed. Try again.';
      $('client-status').hidden = false;
    } else authScreen('Sign-out failed. Try again.', { error: true, account: true, heading: 'Account access' });
  } finally {
    button.disabled = false;
  }
});

function closeAccountOutside(event) {
  const account = $('account');
  if (account.open && !account.contains(event.target)) account.open = false;
}

document.addEventListener('click', closeAccountOutside);
document.addEventListener('focusin', closeAccountOutside);
$('account').addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('account').open) {
    event.preventDefault();
    $('account').open = false;
    $('account-summary').focus();
  }
});

$('retry-auth').addEventListener('click', start);
$('client-organization').addEventListener('change', () => {
  $('client-edit-status').textContent = '';
  renderClientOrganization();
});
$('load-more-client-events').addEventListener('click', () => {
  const organization = state.clientOrganizations?.find(row => row.id === $('client-organization').value);
  if (organization && !$('load-more-client-events').disabled) void loadClientEvents(organization, true);
});
$('client-event-list').addEventListener('click', event => {
  const button = event.target.closest('button');
  const organization = selectedClientOrganization();
  if (!button || !organization) return;
  if (button.dataset.clientEvent) void clientEventDetails.open(organization.id, button.dataset.clientEvent);
  if (button.dataset.clientEdit && clientEditorRoles.has(organization.role)) clientWorkspace.openEvent(button.dataset.clientEdit, organization.id);
  if (button.dataset.clientArchive && ['owner','admin'].includes(organization.role)) void archiveClientEvent(organization, button);
  if (button.dataset.clientPublish && ['owner','admin'].includes(organization.role)) {
    const row = state.clientEvents.find(entry => entry.id === button.dataset.clientPublish);
    if (row) void clientWorkspace.publishEvent(row, organization.id, button);
  }
});
$('membership-organization').addEventListener('change', resetMembershipEditor);
$('add-membership-organization').addEventListener('click', () => openRelatedRecord('organizations', {
  onCreated(row) {
    const picker = $('membership-organization');
    picker.add(option(row.id, row.name));
    picker.value = row.id;
    resetMembershipEditor();
    picker.focus();
  },
}));
$('membership-user').addEventListener('input', resetMembershipEditor);
$('membership-editor').addEventListener('submit', event => {
  event.preventDefault();
  void lookupMembership();
});
$('save-membership').addEventListener('click', saveMembership);
$('access-directory').addEventListener('change', event => {
  const row = event.target.closest('tr');
  const button = row?.querySelector('[data-save-membership]');
  if (button) button.disabled = false;
});
$('access-directory').addEventListener('click', event => {
  const rename = event.target.closest('[data-edit-display-name]');
  if (rename) openDisplayNameEditor(rename);
  const button = event.target.closest('[data-save-membership]');
  if (button) void saveAccessRow(button);
  const assign = event.target.closest('[data-assign-auth]');
  if (!assign || !state.platformAdmin || $('membership-lookup-fields').disabled) return;
  resetMembershipEditor();
  $('membership-tools').open = true;
  $('membership-user').value = assign.dataset.assignAuth;
  $('membership-organization').value = '';
  $('membership-organization').focus();
});
$('edit-display-name-form').addEventListener('submit', saveDisplayName);
$('cancel-display-name').addEventListener('click', closeDisplayNameEditor);
$('edit-display-name').addEventListener('cancel', event => {
  event.preventDefault();
  if (!$('cancel-display-name').disabled) closeDisplayNameEditor();
});
$('refresh').addEventListener('click', () => {
  if (state.screen === 'music' || state.screen === 'websites') void publisher.show(state, true);
  if (state.screen === 'music') return;
  if (state.screen === 'records') void records.reload();
  else if (state.screen === 'access') void loadAccessDirectory();
  else if (state.screen === 'submissions') void clientWorkspace.loadAdmin(state.scope);
  else if (state.screen === 'research') void research.refreshShared();
  else void refreshData();
});
$('new-screen-record').addEventListener('click', () => openManagement(managedScreens[state.screen]?.[0], undefined, 'new'));
$('export-list').addEventListener('click', exportList);
$('back-to-screen').addEventListener('click', () => {
  if (records.canLeave()) returnFromRecords();
});
$('client').addEventListener('change', event => {
  state.scope = event.target.value;
  state.limit = tableLimit;
  render();
  if (state.screen === 'submissions') void clientWorkspace.loadAdmin(state.scope);
  renderAccount();
});
$('add-client-organization').addEventListener('click', () => openRelatedRecord('organizations', {
  onCreated(row) {
    if (row.organization_type === 'studio') return;
    $('client').add(option(row.id, row.name));
    $('client').value = row.id;
    $('client').dispatchEvent(new Event('change'));
  },
}));
$('navigation').addEventListener('click', event => {
  if (!state.platformAdmin) return;
  const button = event.target.closest('[data-screen]');
  if (!button) return;
  if (state.screen === 'records' && !records.canLeave()) return;
  if (state.screen !== button.dataset.screen) $('include-past-items').checked = false;
  if (state.screen !== button.dataset.screen) $('scene-publication').value = '';
  if (state.screen !== button.dataset.screen) state.sceneNotice = null;
  if (button.dataset.screen === 'records') {
    state.returnScreen = null;
    state.returnEvent = null;
    state.screen = 'records';
    render();
    void records.show();
    $('screen-title').focus();
    return;
  }
  if (state.screen === 'records') records.reset();
  state.screen = button.dataset.screen;
  state.limit = tableLimit;
  $('search').value = '';
  $('filter').replaceChildren();
  $('sort').replaceChildren();
  render();
  if (state.screen === 'access') void loadAccessDirectory();
  if (state.screen === 'submissions') void clientWorkspace.loadAdmin(state.scope);
  if (state.screen === 'research') void research.refreshShared();
  $('screen-title').focus();
});
$('results').addEventListener('change', event => {
  if (event.target.matches('[data-media-change]')) void changeMedia(event.target);
});
$('results').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.event) openEvent(button.dataset.event);
  if (button.dataset.artistEvents) openArtistEvents(button.dataset.artistEvents);
  if (button.dataset.manage) openManagement(button.dataset.manage, button.dataset.recordId, button.dataset.recordMode);
  if (button.dataset.viewAsset) openAsset(button.dataset.viewAsset);
  if (button.dataset.confirmScene) void confirmScenePage(button);
  if (button.dataset.queue) {
    state.queue = button.dataset.queue;
    state.limit = tableLimit;
    render();
    $('results').querySelector('[aria-pressed="true"]').focus();
  }
  if (button.hasAttribute('data-sort-column')) {
    const column = Number(button.dataset.sortColumn);
    const direction = button.closest('th').getAttribute('aria-sort');
    const scrollLeft = button.closest('.table-wrap').scrollLeft;
    state.tableSort.set(tableSortKey(), nextSort({ column, direction }, column));
    render();
    const replacement = $('results').querySelector(`[data-sort-column="${column}"]`);
    if (replacement) {
      replacement.closest('.table-wrap').scrollLeft = scrollLeft;
      replacement.focus({ preventScroll: true });
    }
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
$('close-artist-events').addEventListener('click', () => $('artist-events').close());
$('artist-events-content').addEventListener('click', event => {
  const button = event.target.closest('[data-event]');
  if (button) openEvent(button.dataset.event);
});
for (const id of ['search', 'filter', 'sort', 'include-past', 'include-cancelled', 'include-past-items', 'include-inactive-sites', 'venue-region', 'venue-local', 'scene-publication']) {
  $(id).addEventListener(id === 'search' ? 'input' : 'change', () => {
    if (id === 'sort') state.tableSort.delete(tableSortKey());
    state.limit = tableLimit;
    render();
  });
}

void start();
