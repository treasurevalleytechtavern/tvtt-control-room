import { mountCampaign } from './campaign.mjs';
import { recordTypes } from './record-fields.mjs';
import { mountArtistDirectory, mountVenueDirectory } from './artist-directory.mjs';
import { compareArtistNames } from './artist-sort-v1.mjs';
import { nextSort, sortHeader, sortTableRows } from './table-sort.mjs';
import { httpUrl, label } from './domain.mjs';
import { detachRecordRelationship, relationshipKeys, saveCoreRecord } from './core.mjs';
import { mountRecordImagery } from './venue-imagery.mjs';
import { assetPreviewPanel, mountAssetPreview } from './media-preview.mjs';
import { youtubePlayer } from './profile-template.mjs';

const related = {
  events: ['event_artists', 'ticket_links', 'event_genres', 'event_promoters', 'event_tours',
    'event_assets', 'event_publications', 'internal_notes', 'verification_records', 'tasks'],
  artists: ['artist_assets', 'artist_genres', 'event_artists', 'contacts', 'internal_notes', 'verification_records', 'tasks'],
  venues: ['venue_assets', 'events', 'contacts', 'internal_notes', 'verification_records', 'tasks'],
  promoters: ['event_promoters', 'contacts', 'internal_notes', 'verification_records', 'tasks'],
  tours: ['tour_assets', 'event_tours', 'internal_notes', 'verification_records', 'tasks'],
  assets: ['event_assets', 'artist_assets', 'venue_assets', 'tour_assets', 'internal_notes', 'tasks'],
  websites: ['website_artists', 'website_promoters', 'website_venues', 'event_publications', 'internal_notes', 'tasks'],
  organizations: ['websites', 'events', 'assets', 'organization_memberships'],
  sources: ['verification_records'],
  genres: ['event_genres', 'artist_genres'],
};
const entityKeys = {
  events: 'event_id', artists: 'artist_id', venues: 'venue_id', promoters: 'promoter_id', tours: 'tour_id',
  assets: 'asset_id', websites: 'website_id', organizations: 'organization_id', sources: 'source_id',
  genres: 'genre_id',
};
const duplicable = new Set(['events', 'artists', 'venues', 'promoters', 'tours', 'genres', 'tasks', 'sources', 'internal_notes']);
const lockedOnDuplicate = new Set(['slug', 'publication_status', 'status', 'directory_status', 'confirmed_at',
  'cancellation_message', 'completed_at', 'completion_notes', 'last_verified_at']);
const displayFields = ['name', 'title', 'display_name', 'field_name', 'label', 'status', 'event_date', 'asset_type',
  'publication_status', 'priority', 'city', 'region', 'activity_status', 'directory_status', 'role',
  'appearance_status', 'usage_role', 'website_id', 'artist_id', 'asset_id', 'genre_id', 'venue_id', 'tour_id',
  'event_id', 'promoter_id', 'action', 'performed_at', 'created_at'];
const hiddenReadFields = new Set(['id', 'created_by', 'updated_by', 'approved_by', 'checked_by',
  'resolved_by', 'performed_by', 'storage_path', 'record_id', 'record_key', 'legacy_id']);
const themeFields = new Set(['theme_settings', 'display_settings']);
const assetLinkFields = new Set(['external_url', 'thumbnail_url', 'preview_url', 'download_url']);
const directorySections = ['Details', 'Location', 'Descriptions', 'Visitor information', 'Links',
  'Venue Page Content', 'Status and options', 'Dates and timing'];
const imageryKinds = { artists: 'artist', venues: 'venue' };
const treasureValleyCities = ['Boise', 'Meridian', 'Nampa', 'Caldwell'];
const treasureValleyLocation = { region: 'Idaho', country: 'United States', market: 'Treasure Valley' };
const canCreateReference = field => {
  const target = recordTypes[field.ref];
  return target && !target.readOnly && target.primary.length === 1 && target.primary[0] === 'id';
};
const archiveRestore = { events: 'pending', tours: 'pending', assets: 'needs_review',
  organizations: 'inactive', contacts: 'inactive', websites: 'development' };
const relationsWithOneParent = {
  tasks: ['event_id', 'artist_id', 'venue_id', 'promoter_id', 'tour_id', 'asset_id', 'website_id'],
  internal_notes: ['event_id', 'artist_id', 'venue_id', 'promoter_id', 'tour_id', 'asset_id', 'website_id', 'contact_id'],
  verification_records: ['event_id', 'artist_id', 'venue_id', 'promoter_id', 'tour_id'],
};

const chars = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => chars[char]);
const titleFor = key => ({ organization_id: 'Client', info_url: 'Event information URL',
  is_primary: 'Primary', is_public: 'Public', url: 'URL', seo_title: 'SEO title',
  primary_asset_id: 'Primary asset override', assigned_to: 'Assignee', default_age_policy: 'Ages and age restrictions',
  ticketing_url: 'Ticketing URL', youtube_url: 'YouTube URL', youtube_video_url: 'YouTube video URL',
  spotify_url: 'Spotify URL', spotify_track_url: 'Spotify track URL',
  page_heading_1: 'Heading 1', page_body_1: 'Body 1', page_heading_2: 'Heading 2',
  page_body_2: 'Body 2', page_heading_3: 'Heading 3', page_body_3: 'Body 3' })[key] || label(key.replace(/_id$/, ''));
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const identity = (meta, row) => JSON.stringify(meta.primary.map(key => row[key]));
const getField = (meta, key) => meta.fields.find(field => field.key === key);
const slugFor = name => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function localValue(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return '';
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 23);
}

function formValue(field, value) {
  if (value == null) return '';
  if (field.type === 'datetime') return localValue(value);
  if (field.type === 'json') return JSON.stringify(value, null, 2);
  return String(value);
}

async function fetchRows(client, table, select, filter, order) {
  const rows = [];
  const pageSize = 250;
  while (true) {
    let query = client.from(table).select(select);
    if (filter) query = query.eq(filter.key, filter.value);
    for (const column of order) query = query.order(column);
    const { data, error } = await query.range(rows.length, rows.length + pageSize - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

function displayError(error) {
  const messages = {
    '42501': 'TVTT Core denied this action.',
    '23503': 'A related record is missing. Refresh the records and try again.',
    '23505': 'A record, slug, or primary selection already exists. Review the related records.',
    '23514': 'TVTT Core rejected a field combination. Check dates, linked-record choices, and required values.',
    '22P02': 'A value is invalid. Check dates, numbers and choices.',
  };
  return messages[error.code] || error.message || 'TVTT Core could not complete this request.';
}

function selectFields(meta) {
  return [...new Set([...meta.primary, ...meta.fields.map(field => field.key)])].join(',');
}

function configureArtistMedia(form) {
  const { youtube_url: channel, youtube_video_url: video, spotify_url: spotify, spotify_track_url: track } = form.elements;
  function update() {
    const hasSpotify = Boolean(spotify.value.trim());
    video.closest('label').hidden = video.disabled = hasSpotify || !channel.value.trim();
    track.closest('label').hidden = track.disabled = !hasSpotify;
    video.setCustomValidity(video.disabled || !video.value || youtubePlayer(video.value)
      ? '' : 'Enter a YouTube video or playlist URL.');
  }
  for (const field of [channel, video, spotify]) field.addEventListener('input', update);
  update();
}

function configureTreasureValleyCity(form) {
  const preset = form.querySelector('[data-treasure-valley-city]');
  if (!preset) return;
  const { city } = form.elements;
  const location = Object.entries(treasureValleyLocation).map(([key, value]) => [form.elements.namedItem(key), value]);
  function reflectLocation() {
    preset.value = treasureValleyCities.includes(city.value) && location.every(([input, value]) => input.value === value)
      ? city.value : '';
  }
  for (const input of [city, ...location.map(([input]) => input)]) input.addEventListener('input', reflectLocation);
  preset.addEventListener('change', () => {
    if (!treasureValleyCities.includes(preset.value)) return;
    city.value = preset.value;
    for (const [input, value] of location) input.value = value;
    city.dispatchEvent(new Event('input', { bubbles: true }));
    city.dispatchEvent(new Event('change', { bubbles: true }));
  });
  reflectLocation();
}

export function createRecordsWorkspace(root, { getClient, getScope, canDetach, onChange, onEventEdit, onCreateRelated, isPastRecord,
  getImageUploadSettings, assetOrigin, onPublicationChange }) {
  let table = 'events';
  let filter = null;
  let version = 0;
  let rows = [];
  let references = new Map();
  let genreParents = new Map();
  let dirty = false;
  let saving = false;
  let limit = 75;
  let needle = '';
  let includePast = false;
  let tableSort;
  let entryPoint = {};
  let requested = null;
  let recordImagery;
  let campaignOwner;

  const current = () => recordTypes[table];
  const isDetachable = () => canDetach() && Object.hasOwn(relationshipKeys, table);
  const find = key => rows.find(row => identity(current(), row) === key);
  const byId = (field, value) => references.get(field.ref)?.get(value);
  function showValue(field, value) {
    if (value == null || value === '') return '—';
    if (field.type === 'relation') return byId(field, value) || 'Linked record';
    if (field.type === 'enum') return label(value);
    if (field.type === 'boolean') return value ? 'Yes' : 'No';
    if (field.type === 'datetime') return new Date(value).toLocaleString();
    if (table === 'tours' && field.key === 'theme_settings' && value.oathboundCampaign) {
      const campaign = value.oathboundCampaign;
      return campaign.enabled ? [campaign.theme, localValue(campaign.startsAt), localValue(campaign.endsAt), 'Priority ' + campaign.priority].join(' · ') : 'Website takeover off';
    }
    if (field.type === 'json') return JSON.stringify(value, null, 2);
    return String(value);
  }

  function recordName(row) {
    const meta = current();
    const title = getField(meta, meta.title);
    const candidate = row[meta.title] ? showValue(title, row[meta.title]) : '';
    return candidate || row.provider || row.url || (row.created_at ? new Date(row.created_at).toLocaleString() : 'Record');
  }

  function canLeave() {
    return !saving && !recordImagery?.busy && (!dirty || confirm('Discard unsaved record changes?'));
  }

  function clearImagery() {
    recordImagery?.dispose();
    recordImagery = null;
  }

  function imagerySection(kind, record) {
    return `<details data-record-imagery data-${kind}-imagery class="draft-section"><summary><strong>${label(kind)} imagery</strong></summary>
      <div>${record ? `<p class="count">Image selections save separately from the record details. Removing a selection keeps the Media record and its links.</p>
      <p class="save-status" data-image-status role="status"></p><div data-venue-image-content></div>
      <div class="record-fieldset venue-image-picker" data-venue-image-picker hidden></div>
      <button type="button" data-image-action="reload">Reload images</button>` :
      `<p class="count">Save the ${kind} to add imagery.</p>`}</div></details>`;
  }

  function bindImagery(record, kind) {
    const panel = root.querySelector('[data-record-imagery]');
    if (!panel) return;
    const client = getClient();
    recordImagery = mountRecordImagery(panel, {
      client, record, kind, assetOrigin, imageSettings: getImageUploadSettings, onUpload: onChange,
      loadAssets: fields => fetchRows(client, 'assets', fields, null, ['id']),
    });
  }

  function invalidGenreParent(parentId, genreId) {
    const seen = new Set();
    for (let id = parentId; id; id = genreParents.get(id)) {
      if (id === genreId || seen.has(id)) return true;
      seen.add(id);
    }
    return false;
  }

  function reset() {
    clearImagery();
    version++;
    dirty = false;
    includePast = false;
    tableSort = undefined;
    saving = false;
    rows = [];
    references = new Map();
    genreParents = new Map();
    entryPoint = {};
    requested = null;
    root.replaceChildren();
  }

  async function show(next = table, target, context = null, message = '', entry = {}) {
    if (!getClient() || !recordTypes[next]) return;
    clearImagery();
    const token = ++version;
    if (next !== table || context?.key !== filter?.key) {
      includePast = false;
      tableSort = undefined;
    }
    table = next;
    filter = context;
    entryPoint = entry;
    requested = target;
    dirty = false;
    saving = false;
    limit = 75;
    needle = '';
    rows = [];
    references = new Map();
    genreParents = new Map();
    const meta = current();
    const chooser = entry.mode ? '' : `
      <label for="record-area">Record type</label>
      <select id="record-area">${Object.entries(recordTypes).map(([key, def]) =>
        `<option value="${key}" ${key === table ? 'selected' : ''}>${escape(def.label)}</option>`).join('')}</select>`;
    const contextActions = context && !entry.mode ? `<button type="button" data-record-action="parent">Back to parent</button>
        <button type="button" data-record-action="all">Clear record filter</button>` : '';
    root.innerHTML = `${chooser || context ? `<div class="records-toolbar">${chooser}
      ${context ? `<span class="badge">${escape(context.name)}</span>` : ''}${contextActions}</div>` : ''}
    <div id="records-content"><p role="status">Loading ${escape(meta.label.toLowerCase())}…</p></div>`;
    try {
      const client = getClient();
      const relationTypes = [...new Set(meta.fields.filter(field => field.type === 'relation').map(field => field.ref))];
      const genreHierarchy = new Map();
      let tourOwner;
      const rowFilter = context || (entry.mode === 'edit' && target?.id ? { key: 'id', value: target.id } : null);
      const [loaded, choices] = await Promise.all([
        entry.mode === 'new' ? [] : fetchRows(client, table, selectFields(meta), rowFilter, meta.primary),
        Promise.all(relationTypes.map(async name => {
          const def = recordTypes[name];
          const cols = name === 'event_publications' ? ['id', 'website:websites(name)', 'event:events(name)']
            : def.title === 'display_name' ? ['id', 'display_name'] :
            [...new Set(['id', def.title, ...(name === 'events' ? ['event_date'] : [])])];
          const loadCampaignOwner = next === 'tours' && name === 'organizations';
          if (loadCampaignOwner) cols.push('slug');
          const loadParents = next === 'genres' && name === 'genres';
          if (loadParents) cols.push('parent_genre_id');
          const options = await fetchRows(client, name, cols.join(','), null, ['id']);
          if (loadCampaignOwner) tourOwner = options.find(row => row.slug === 'oathbound')?.id;
          if (loadParents) for (const row of options) genreHierarchy.set(row.id, row.parent_genre_id);
          return [name, new Map(options.map(row => [row.id, (name === 'event_publications'
            ? [row.event?.name, row.website?.name || 'Website publication']
            : [row[def.title] || 'Unnamed record', row.event_date])
            .filter(Boolean).join(' · ')]))];
        })),
      ]);
      if (token !== version) return;
      rows = loaded;
      references = new Map(choices);
      campaignOwner = tourOwner;
      genreParents = genreHierarchy;
      if (entry.mode === 'new') {
        openForm(null, false, entry.initialValues);
        return;
      }
      if (target) {
        const selected = rows.find(row => meta.primary.every(key => row[key] === target[key]));
        if (selected) {
          if (entry.researchDraft && entry.researchDraft.target.updatedAt !== selected.updated_at) {
            throw new Error('This Core record changed after the research assignment was prepared. Review the current record before applying the research.');
          }
          if (entry.mode === 'edit') openForm(selected, false, entry.researchDraft?.values);
          else openRecord(selected);
          return;
        }
      }
      renderList(message || (target ? 'This record is no longer available.' : ''));
    } catch (error) {
      if (token === version) root.querySelector('#records-content').innerHTML = `<p class="empty error" role="status">${escape(displayError(error))}</p>
        <button type="button" data-record-action="retry">Try again</button>`;
    }
  }

  function renderList(message = '') {
    dirty = false;
    const dated = ['events', 'tours', 'assets'].includes(table)
      || current().fields.some(field => ['event_id', 'tour_id', 'asset_id'].includes(field.key));
    const pastLabel = table === 'assets' ? 'Include past and archived items' : 'Include past items';
    root.querySelector('#records-content').innerHTML = `
      <div class="controls record-list-controls">
        <label>Search <input id="record-search" type="search" value="${escape(needle)}"></label>
        ${isPastRecord && dated ? `<label class="checkbox"><input type="checkbox" data-record-include-past${includePast ? ' checked' : ''}> ${pastLabel}</label>` : ''}
        ${current().readOnly ? '' : '<button type="button" data-record-action="new">New record</button>'}
      </div>
      ${message ? `<p class="save-status" role="status">${escape(message)}</p>` : ''}
      <div id="record-table"></div>`;
    fillTable();
  }

  function fillTable() {
    const meta = current();
    const detachable = isDetachable();
    const fields = displayFields.filter(key => key !== meta.title && getField(meta, key) && key !== filter?.key).slice(0, 4);
    const now = new Date();
    const all = rows.filter(row => (includePast || !isPastRecord?.(table, row, now))
      && [recordName(row), ...fields.map(key => showValue(getField(meta, key), row[key]))]
        .join(' ').toLowerCase().includes(needle.toLowerCase().trim()));
    const title = getField(meta, meta.title);
    const active = tableSort?.column ?? (table === 'artists' || title?.ref === 'artists' ? 0 : null);
    const sort = active === null ? null : tableSort ?? { column: active, direction: 'ascending' };
    const field = active > 0 ? getField(meta, fields[active - 1]) : title;
    const read = active === 0 ? recordName : row => {
      const value = row[field.key];
      if (value == null || value === '') return null;
      return field.type === 'datetime' ? Date.parse(value) : field.type === 'number' ? Number(value) : showValue(field, value);
    };
    const compare = (active === 0 && table === 'artists') || field?.ref === 'artists' ? compareArtistNames : undefined;
    const slice = (sort ? sortTableRows(all, read, sort.direction, compare) : all).slice(0, limit);
    root.querySelector('#record-table').innerHTML = slice.length ? `<p class="count" role="status">${slice.length} of ${all.length}</p>
      <div class="table-wrap" role="region" aria-label="${escape(meta.label)}" tabindex="0">
      <table><thead><tr>${sortHeader('Record', 0, sort)}${fields.map((key, index) => sortHeader(escape(titleFor(key)), index + 1, sort)).join('')}
      ${detachable ? '<th scope="col">Actions</th>' : ''}</tr></thead>
      <tbody>${slice.map(row => `<tr><td><button type="button" class="record-link" data-record-action="view"
        data-record-key="${escape(identity(meta, row))}">${escape(recordName(row))}</button></td>${fields.map(key =>
        `<td>${escape(showValue(getField(meta, key), row[key]))}</td>`).join('')}
        ${detachable ? `<td>${detachButton(meta, row)}</td>` : ''}</tr>`).join('')}</tbody></table></div>
      ${slice.length < all.length ? '<button type="button" data-record-action="more">Show more</button>' : ''}`
      : '<p class="empty">No matching records.</p>';
  }

  function detachButton(meta, row, fromDetails = false) {
    return `<button type="button" data-record-action="detach" data-record-key="${escape(identity(meta, row))}"
      ${fromDetails ? 'data-from-details="true"' : 'class="record-link"'}
      aria-label="Remove link for ${escape(recordName(row))}">Remove link</button>`;
  }

  function openRecord(row, message = '') {
    clearImagery();
    dirty = false;
    const meta = current();
    const fields = meta.fields.filter(field => !hiddenReadFields.has(field.key) && row[field.key] != null);
    const lifecycle = lifecycleActions(row);
    root.querySelector('#records-content').innerHTML = `<div class="table-heading"><h2>${escape(recordName(row))}</h2>
      ${entryPoint.exit ? '' : '<button type="button" data-record-action="list">Back to list</button>'}
      ${meta.fields.some(field => !field.readOnly && !meta.primary.includes(field.key)) ? `<button type="button" data-record-action="edit" data-record-key="${escape(identity(meta, row))}">Edit</button>` : ''}
      ${isDetachable() ? detachButton(meta, row, true) : ''}
      ${duplicable.has(table) ? `<button type="button" data-record-action="duplicate" data-record-key="${escape(identity(meta, row))}">Duplicate</button>` : ''}
      ${table === 'events' ? `<button type="button" data-record-action="match" data-record-key="${escape(identity(meta, row))}">Match websites</button>` : ''}
      ${table === 'events' && !['cancelled', 'archived'].includes(row.status) ? `<button type="button" data-record-action="reschedule" data-record-key="${escape(identity(meta, row))}">Reschedule</button>
      <button type="button" data-record-action="cancel-event" data-record-key="${escape(identity(meta, row))}">Cancel event</button>` : ''}
      ${lifecycle.map(([title,key,value]) => `<button type="button" data-record-action="status"
        data-record-key="${escape(identity(meta, row))}" data-field="${key}" data-value="${value}">${title}</button>`).join('')}
      </div><p id="record-feedback" class="save-status" role="status">${escape(message)}</p>
      ${table === 'assets' ? assetPreviewPanel() : ''}
      ${related[table] ? `<div class="record-related" aria-label="Related records">${related[table].map(key =>
        `<button type="button" data-record-action="related" data-related="${key}" data-record-key="${escape(identity(meta, row))}">${escape(recordTypes[key].label)}</button>`).join('')}</div>` : ''}
      ${imageryKinds[table] ? imagerySection(imageryKinds[table], row) : ''}
      ${['artists', 'venues'].includes(table) ? `<details data-registry-directory ${table === 'artists' ? 'data-artist-directory' : ''} class="record-fieldset">
        <summary>${table === 'venues' ? 'Publish to TVTT Scene' : 'TVTT Artist Directory'}</summary><p role="status" class="save-status"></p><div data-directory-tools></div>
        </details>` : ''}
      <dl>${fields.map(field => `<dt>${escape(titleFor(field.key))}</dt><dd>${escape(showValue(field, row[field.key]))}</dd>`).join('')}</dl>`;
    if (imageryKinds[table]) bindImagery(row, imageryKinds[table]);
    if (table === 'assets') mountAssetPreview(root.querySelector('[data-media-file]'), getClient(), row, assetOrigin(row));
    const directory = root.querySelector('[data-registry-directory]');
    directory?.addEventListener('toggle', () => {
      if (!directory.open || directory.dataset.loaded) return;
      const client = getClient();
      if (!client) return;
      directory.dataset.loaded = 'true';
      const mountDirectory = table === 'venues' ? mountVenueDirectory : mountArtistDirectory;
      const registry = table;
      void mountDirectory(directory, client, row.id, settings => {
        if (directory.isConnected) onPublicationChange?.(registry, row.id, settings);
      });
    });
  }

  function confirmDetach(row, fromDetails) {
    if (!row || !isDetachable()) return;
    const meta = current();
    const [parentKey, linkedKey] = relationshipKeys[table];
    const parent = showValue(getField(meta, parentKey), row[parentKey]);
    const linked = showValue(getField(meta, linkedKey), row[linkedKey]);
    const detail = linkedKey === 'asset_id'
      ? 'The Media record, file and its other links will remain.'
      : 'Both records and their other links will remain.';
    root.querySelector('#records-content').innerHTML = `<h2>Remove link</h2>
      <p id="relationship-confirmation">Remove the link between <strong>${escape(parent)}</strong> and <strong>${escape(linked)}</strong>? ${detail}</p>
      <form class="detail-actions" aria-describedby="relationship-confirmation">
        <div class="actions"><button type="submit">Remove link</button><button type="button" id="cancel-record-detach">Cancel</button></div>
        <p class="save-status" role="status"></p>
      </form>`;
    const cancel = root.querySelector('#cancel-record-detach');
    cancel.addEventListener('click', () => {
      if (fromDetails) openRecord(row);
      else renderList();
    });
    cancel.focus();
    const form = root.querySelector('form');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (saving || !isDetachable()) return;
      const token = version;
      const key = identity(meta, row);
      const status = form.querySelector('[role="status"]');
      saving = true;
      for (const button of form.elements) button.disabled = true;
      status.textContent = 'Removing link…';
      status.classList.remove('error');
      try {
        await detachRecordRelationship(getClient(), table, row);
        if (token !== version) return;
        rows = rows.filter(candidate => identity(meta, candidate) !== key);
        renderList('Link removed.');
        root.querySelector('#record-search')?.focus();
        onChange();
      } catch (error) {
        if (token === version) {
          status.textContent = displayError(error);
          status.classList.add('error');
        }
      } finally {
        if (token === version) saving = false;
        for (const button of form.elements) button.disabled = false;
      }
    });
  }

  function lifecycleActions(row) {
    if (row.status === 'archived' && archiveRestore[table]) return [['Restore', 'status', archiveRestore[table]]];
    const actions = archiveRestore[table] ? [['Archive', 'status', 'archived']] : [];
    if (['organizations', 'contacts', 'websites'].includes(table)) {
      actions.push(row.status === 'active' ? ['Deactivate', 'status', 'inactive'] : ['Activate', 'status', 'active']);
    }
    if (table === 'artists' || table === 'venues') {
      actions.push(row.activity_status === 'active'
        ? ['Deactivate', 'activity_status', table === 'artists' ? 'inactive' : 'temporarily_closed']
        : ['Activate', 'activity_status', 'active']);
    }
    if (table === 'tasks') actions.push(row.status === 'completed'
      ? ['Reopen task', 'status', 'open'] : ['Complete task', 'status', 'completed']);
    return actions;
  }

  function openForm(row, duplicate = false, initialValues = {}) {
    clearImagery();
    dirty = false;
    const meta = current();
    const original = duplicate ? null : row;
    const organization = filter ? filter.organizationId : entryPoint.organizationId ?? getScope();
    const defaults = organization && meta.fields.some(field => field.key === 'organization_id')
      ? { organization_id: organization } : {};
    const data = duplicate ? Object.fromEntries(Object.entries(row).filter(([key]) => !lockedOnDuplicate.has(key)))
      : { ...(row || defaults), ...initialValues };
    if (duplicate && data[meta.title]) data[meta.title] += ' (copy)';
    const fields = meta.fields.filter(field => !field.readOnly && field.key !== filter?.key
      && !(original && meta.primary.includes(field.key)));
    const progressive = ['artists', 'promoters', 'venues'].includes(table);
    const availableSections = new Set(fields.map(field => field.section || 'Details'));
    const sections = progressive
      ? [...new Set([...directorySections, ...availableSections])].filter(section => availableSections.has(section))
      : [...availableSections];
    const imageryKind = imageryKinds[table];
    const recordLabel = escape(entryPoint.label || 'record');
    root.querySelector('#records-content').innerHTML = `<h2>${original ? 'Edit' : duplicate ? 'Duplicate' : 'New'} ${recordLabel}</h2>
      ${duplicate ? '<p>Copies create a new record. Related records are added separately.</p>' : ''}
      ${entryPoint.researchDraft ? '<p>Approved research is prefilled. Check the values before saving to TVTT Core.</p>' : ''}
      ${table === 'assets' && original ? assetPreviewPanel() : ''}
      ${table === 'events' || table === 'event_publications' ? '<p>Approval and timing can affect what is visible on websites. New records start private or in draft by default.</p>' : ''}
      ${fields.some(field => field.type === 'datetime') ? `<p class="count">Date and time inputs use ${escape(localZone)}.</p>` : ''}
      ${imageryKind ? imagerySection(imageryKind, original) : ''}
      <form id="record-form">${sections.map((section, index) => {
        const sectionFields = fields.filter(field => (field.section || 'Details') === section);
        const market = sectionFields.some(field => field.key === 'region') && sectionFields.find(field => field.key === 'market');
        const renderField = field => control(field, data[field.key] ?? (!original ? field.default : null), Boolean(original));
        const controls = sectionFields.filter(field => field !== market).map(field => market && field.key === 'region'
          ? `<div class="record-field-stack">${renderField(field)}${renderField(market)}</div>` : renderField(field));
        const cityPreset = progressive && section === 'Location' ? `<label>Treasure Valley city
          <select data-treasure-valley-city><option value="">Choose a city</option>
          ${treasureValleyCities.map(city => `<option>${escape(city)}</option>`).join('')}</select></label>` : '';
        const grid = `<div class="event-fields${market ? ' record-location-fields' : ''}">${cityPreset}${controls.join('')}</div>`;
        if (progressive) {
          return `<details class="draft-section" data-record-section ${index === 0 || sectionFields.some(field => Object.hasOwn(initialValues, field.key)) ? 'open' : ''}>
            <summary><strong>${escape(section)}</strong></summary><div>${grid}</div></details>`;
        }
        return `<fieldset class="record-fieldset"><legend>${escape(section)}</legend>${grid}</fieldset>`;
      }).join('')}
        <div class="actions"><button type="submit" class="primary">Save record</button>
        <button type="button" data-record-action="cancel">Cancel</button></div>
        <p id="record-feedback" class="save-status" role="status"></p>
      </form>`;
    if (imageryKind && original) bindImagery(original, imageryKind);
    if (table === 'assets' && original) {
      mountAssetPreview(root.querySelector('[data-media-file]'), getClient(), original, assetOrigin(original));
    }
    const form = root.querySelector('#record-form');
    for (const field of fields.filter(field => field.type === 'relation')) {
      const search = form.querySelector(`[data-relation-search="${field.key}"]`);
      const select = form.elements.namedItem(field.key);
      const isParentGenre = table === 'genres' && field.key === 'parent_genre_id';
      function populate(value) {
        const needle = search.value.trim().toLowerCase();
        const choices = [...(references.get(field.ref) || [])]
          .filter(([id, name]) => id === value || (name.toLowerCase().includes(needle)
            && (!isParentGenre || !invalidGenreParent(id, original?.id))))
          .sort((a, b) => field.ref === 'artists' ? compareArtistNames(a[1], b[1]) : a[1].localeCompare(b[1]));
        const placeholder = isParentGenre || choices.length ? (field.required ? 'Choose a record' : 'None') : 'No matching records';
        select.replaceChildren(new Option(placeholder, ''), ...choices.map(([id, name]) => new Option(name, id)));
        select.value = value || '';
      }
      populate(data[field.key]);
      search.addEventListener('input', () => populate(select.value));
      const create = form.querySelector(`[data-create-reference="${field.key}"]`);
      create?.addEventListener('click', () => {
        if (saving) return;
        const token = version;
        const owner = form.elements.namedItem('organization_id')?.value || organization;
        onCreateRelated(field.ref, {
          organizationId: owner, name: search.value.trim(),
          onCreated(row, label) {
            if (token !== version) return;
            references.get(field.ref).set(row.id, label);
            if (isParentGenre) genreParents.set(row.id, row.parent_genre_id);
            search.value = '';
            populate(row.id);
            dirty = true;
            select.focus();
          },
        });
      });
    }
    if (table === 'tours') mountCampaign(form, getClient(), campaignOwner, duplicate, () => { dirty = true; });
    const initial = new FormData(form);
    if (entryPoint.researchDraft) {
      for (const [key, value] of Object.entries(initialValues)) {
        if (original && original[key] !== value) initial.delete(key);
      }
      dirty = true;
    }
    if (table === 'artists') configureArtistMedia(form);
    configureTreasureValleyCity(form);
    if (!original && form.elements.namedItem('slug')) {
      const slug = form.elements.namedItem('slug');
      const name = form.elements.namedItem(meta.title);
      let suggestion = '';
      if ((duplicate || !slug.value) && name?.value) {
        suggestion = slugFor(name.value);
        slug.value = suggestion;
      }
      name?.addEventListener('input', () => {
        if (slug.value && slug.value !== suggestion) return;
        suggestion = slugFor(name.value);
        slug.value = suggestion;
      });
    }
    form.addEventListener('input', event => { if (event.target.name) dirty = true; });
    if (progressive) {
      const advanced = new WeakSet();
      form.addEventListener('change', event => {
        const section = event.target.closest('[data-record-section]');
        const next = section?.nextElementSibling;
        if (!event.target.name || !next?.matches('[data-record-section]') || advanced.has(section)) return;
        const fields = section.querySelectorAll('input[name], select[name], textarea[name]');
        if ([...fields].some(field => !field.validity.valid)) return;
        advanced.add(section);
        next.open = true;
      });
      form.addEventListener('invalid', event => {
        const section = event.target.closest('[data-record-section]');
        if (section) section.open = true;
      }, true);
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!saving && !recordImagery?.busy) void save(form, meta, original, fields, initial);
    });
    form.querySelector(':is(input, select, textarea)')?.focus();
  }

  function control(field, value, editing) {
    const name = escape(field.key);
    const displayed = formValue(field, value);
    const required = field.required && (editing || !field.databaseDefault) ? ' required' : '';
    const prompt = `<span>${escape(titleFor(field.key))}${required ? ' <span class="required-mark" aria-hidden="true">*</span>' : ''}</span>`;
    if (field.type === 'relation') return `<div class="relation-field">
      <label>Search ${escape(titleFor(field.key).toLowerCase())}<input type="search" data-relation-search="${name}"></label>
      <label>${prompt}<select name="${name}"${required}></select></label>
      ${onCreateRelated && canCreateReference(field) ? `<button class="record-link" type="button" data-create-reference="${name}">Add new ${escape(field.ref === 'organizations' ? 'organization' : titleFor(field.key).toLowerCase())}</button>` : ''}</div>`;
    if (field.type === 'enum' || field.type === 'boolean') {
      const choices = field.type === 'boolean' ? [['true', 'Yes'], ['false', 'No']] : field.choices.map(value => [value, label(value)]);
      return `<label>${prompt}<select name="${name}"${required}><option value="">${field.required ? 'Choose' : 'Unknown / unset'}</option>
        ${choices.map(([value, title]) => `<option value="${escape(value)}" ${displayed === value ? 'selected' : ''}>${escape(title)}</option>`).join('')}</select></label>`;
    }
    if (['json', 'textarea'].includes(field.type)) return `<label class="full-field">${prompt}
      ${themeFields.has(field.key) ? '<span class="count">Enter a JSON object.</span>' : ''}
      <textarea name="${name}" rows="3"${required}>${escape(displayed)}</textarea></label>`;
    const relative = table === 'assets' && assetLinkFields.has(field.key);
    if (table === 'artists' && field.key === 'youtube_url') {
      return `<div class="record-url-help">
        <div class="record-url-heading"><label for="artist-youtube-url">YouTube URL</label>
          <button type="button" class="record-help-trigger" aria-label="About YouTube URLs" aria-describedby="artist-youtube-help">i</button>
        </div>
        <span id="artist-youtube-help" role="tooltip">With no Spotify link, a video or playlist in YouTube video URL adds a player to the profile.</span>
        <input id="artist-youtube-url" name="${name}" type="url" value="${escape(displayed)}">
      </div>`;
    }
    const hint = relative ? 'HTTPS URL or a path starting with / on the client site.' : '';
    return `<label>${prompt}${hint ? `<span class="count">${escape(hint)}</span>` : ''}
      <input name="${name}" type="${relative ? 'text' : field.type === 'datetime' ? 'datetime-local' : field.type}"${required}
      value="${escape(displayed)}"${field.pattern ? ` pattern="${field.pattern}"` : ''}${field.min !== undefined ? ` min="${field.min}"` : ''}
      ${field.max !== undefined ? ` max="${field.max}"` : ''}${['number','time','datetime'].includes(field.type) ? ` step="${field.step || 'any'}"` : ''}></label>`;
  }

  function validate(fields, form, original, initial) {
    const formData = new FormData(form);
    const changes = {};
    for (const field of fields) {
      const raw = formData.get(field.key);
      if (raw === null || (original && initial.get(field.key) === raw)) continue;
      const value = raw.trim();
      if (!value && field.required && (original || !field.databaseDefault)) throw new Error(`${titleFor(field.key)} is required.`);
      if (!value) {
        if (original) changes[field.key] = null;
        continue;
      }
      const relative = table === 'assets' && assetLinkFields.has(field.key) && /^\/[^/\\]/.test(value);
      if (field.type === 'url' && !httpUrl(value) && !relative) throw new Error(`${titleFor(field.key)} must be a valid URL${table === 'assets' && assetLinkFields.has(field.key) ? ' or site-relative path' : ''}.`);
      if (field.type === 'json') {
        try {
          const json = JSON.parse(value);
          if (themeFields.has(field.key) && (!json || typeof json !== 'object' || Array.isArray(json))) throw new Error();
          changes[field.key] = json;
        } catch {
          throw new Error(`${titleFor(field.key)} needs valid JSON.`);
        }
      } else if (field.type === 'datetime') {
        const date = new Date(value);
        if (Number.isNaN(date.valueOf())) throw new Error(`${titleFor(field.key)} needs a valid date and time.`);
        changes[field.key] = date.toISOString();
      } else {
        changes[field.key] = field.type === 'boolean' ? value === 'true' : field.type === 'number' ? Number(value) : value;
      }
    }
    if (filter && !original) changes[filter.key] = filter.value;
    if (table === 'genres' && invalidGenreParent(changes.parent_genre_id, original?.id)) {
      throw new Error('Choose a parent genre outside this genre’s branch.');
    }
    const next = { ...original, ...changes };
    const parents = relationsWithOneParent[table];
    if (parents) {
      const count = parents.filter(key => next[key]).length;
      if (count > 1 || (count !== 1 && table === 'verification_records')) {
        throw new Error(table === 'verification_records' ? 'Choose exactly one related record.' : 'Choose at most one related record.');
      }
    }
    for (const [start, end] of [['event_date','end_date'], ['start_date','end_date'], ['sale_start_at','sale_end_at'],
      ['publish_at','unpublish_at'], ['set_start_at','set_end_at']]) {
      if (next[start] && next[end] && (next[end] < next[start] || (start === 'publish_at' && next[end] === next[start]))) {
        throw new Error(`${titleFor(end)} must be after ${titleFor(start).toLowerCase()}.`);
      }
    }
    if (table === 'events' && original?.event_date && changes.event_date && changes.event_date !== original.event_date) {
      changes.original_event_date = original.original_event_date || original.event_date;
      changes.is_rescheduled = true;
    }
    if (table === 'event_publications' && changes.status === 'approved' && original?.status !== 'approved') {
      changes.approved_at = new Date().toISOString();
    }
    if (table === 'tasks' && changes.status && changes.status !== original?.status && !('completed_at' in changes)) {
      if (changes.status === 'completed') changes.completed_at = new Date().toISOString();
      else if (original?.status === 'completed') changes.completed_at = null;
    }
    return changes;
  }

  async function save(form, meta, original, fields, initial) {
    const feedback = form.querySelector('#record-feedback');
    let changes;
    try {
      changes = validate(fields, form, original, initial);
    } catch (error) {
      feedback.textContent = error.message;
      feedback.classList.add('error');
      return;
    }
    if (original && !Object.keys(changes).length) {
      openRecord(original, 'No changes to save.');
      return;
    }
    if (original && (changes.status === 'archived' || (table === 'events' && changes.status === 'cancelled'))
        && !confirm(`Save this record as ${label(changes.status).toLowerCase()}?`)) return;
    const token = version;
    saving = true;
    const imageryPanel = root.querySelector('[data-record-imagery]');
    if (imageryPanel) imageryPanel.inert = true;
    feedback.textContent = 'Saving…';
    feedback.classList.remove('error');
    const controls = [...form.elements].filter(control => !control.disabled);
    for (const control of controls) control.disabled = true;
    try {
      const data = await saveCoreRecord(getClient(), table, changes, {
        original, primary: meta.primary, columns: selectFields(meta),
      });
      if (token !== version) return;
      if (!original && entryPoint.onCreated) {
        entryPoint.onCreated(data, recordName(data));
        return;
      }
      if (original) rows = rows.map(row => identity(meta, row) === identity(meta, original) ? data : row);
      else rows.push(data);
      if (table === 'genres') {
        genreParents.set(data.id, data.parent_genre_id);
        references.get('genres').set(data.id, data.name);
      }
      openRecord(data, 'Saved to TVTT Core.');
      onChange();
    } catch (error) {
      if (token === version) {
        feedback.textContent = displayError(error);
        feedback.classList.add('error');
      }
    } finally {
      if (token === version) saving = false;
      if (imageryPanel) imageryPanel.inert = false;
      for (const control of controls) control.disabled = false;
    }
  }

  root.addEventListener('input', event => {
    if (event.target.id !== 'record-search') return;
    needle = event.target.value;
    limit = 75;
    fillTable();
  });
  root.addEventListener('change', event => {
    if (event.target.matches('[data-record-include-past]')) {
      includePast = event.target.checked;
      limit = 75;
      fillTable();
      return;
    }
    if (event.target.id !== 'record-area') return;
    if (canLeave()) void show(event.target.value);
    else event.target.value = table;
  });
  root.addEventListener('click', async event => {
    const header = event.target.closest('#record-table [data-sort-column]');
    if (header) {
      const column = Number(header.dataset.sortColumn);
      const direction = header.closest('th').getAttribute('aria-sort');
      const scroll = header.closest('.table-wrap').scrollLeft;
      tableSort = nextSort({ column, direction }, column);
      fillTable();
      const replacement = root.querySelector(`#record-table [data-sort-column="${column}"]`);
      replacement.closest('.table-wrap').scrollLeft = scroll;
      replacement.focus({ preventScroll: true });
      return;
    }
    const button = event.target.closest('[data-record-action]');
    if (!button || !canLeave()) return;
    const action = button.dataset.recordAction;
    const row = find(button.dataset.recordKey);
    switch (action) {
      case 'view': openRecord(row); break;
      case 'detach': confirmDetach(row, button.dataset.fromDetails === 'true'); break;
      case 'edit': if (table === 'events') onEventEdit(row.id); else openForm(row); break;
      case 'reschedule':
        onEventEdit(row.id, 'reschedule');
        break;
      case 'cancel-event':
        onEventEdit(row.id, 'cancel-event');
        break;
      case 'status':
        openForm(row);
        root.querySelector(`[name="${button.dataset.field}"]`).value = button.dataset.value;
        dirty = true;
        root.querySelector('button[type="submit"]').focus();
        break;
      case 'duplicate': openForm(row, true); break;
      case 'new': if (table === 'events') onEventEdit(); else openForm(null); break;
      case 'cancel':
      case 'list':
        clearImagery();
        if (entryPoint.exit) entryPoint.exit();
        else renderList();
        break;
      case 'all': void show(table); break;
      case 'parent': void show(filter.parent, { id: filter.value }); break;
      case 'retry': void show(table, requested, filter, '', entryPoint); break;
      case 'more': limit += 75; fillTable(); break;
      case 'related': void show(button.dataset.related, null,
        { key: entityKeys[table], value: row.id, name: recordName(row), parent: table }); break;
      case 'match': {
        const token = version;
        const feedback = root.querySelector('#record-feedback');
        saving = true;
        button.disabled = true;
        feedback.textContent = 'Matching websites…';
        try {
          const { data, error } = await getClient().rpc('sync_event_publications', { target_event_id: row.id });
          if (error) throw error;
          if (token === version) {
            feedback.textContent = `Matched ${data.matched_websites}, added ${data.created_publications} drafts, withdrew ${data.withdrawn_publications} old matches.`;
            onChange();
          }
        } catch (error) {
          if (token === version) feedback.textContent = displayError(error);
        } finally {
          if (token === version) saving = false;
          button.disabled = false;
        }
        break;
      }
    }
  });

  return { show, canLeave, reset, reload: () => canLeave() && show(table, requested, filter, '', entryPoint), hasDraft: () => dirty };
}
