import { loadEventEditor, saveEventWorkspace, saveBasicEvent, eventUploadExtensions, finishEventUpload } from './core.mjs';
import { associatedArtists, associatedVenues, eligibleTours, suggestedWebsites, eventSlug, hasRelatedChanges,
  cancellingEntireSeries, prepareSeriesCancellation, newEventDraft, restoreSubmission, rowKeys, sameEventSnapshot, serializeEventDraft, serializeSubmission,
  submissionOrganizationDefaults, validateEventDraft } from './event-draft.mjs';
import { httpUrl, indexArtistGenres, label, lineupGenreIds } from './domain.mjs';
import { recordTypes } from './record-fields.mjs';
import { directoryLink } from './directory-profiles.mjs';
import { compareArtistNames } from './artist-sort-v1.mjs';
import { imageUploadDetails, prepareImageUpload } from './image-upload.mjs';

const chars = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => chars[char]);
const sectionTitles = {
  details: 'Event details', lineup: 'Lineup', tickets: 'Tickets and admission', promoters: 'Promoters',
  descriptions: 'Descriptions and SEO', media: 'Media and promotional assets', connections: 'Tours and genres',
  publishing: 'Publishing and announcements', research: 'Research and private notes',
};
const initiallyOpen = ['details', 'lineup', 'tickets'];
const choice = (table, key) => recordTypes[table].fields.find(field => field.key === key)?.choices || [];
const plural = (count, singular, many = singular + 's') => `${count} ${count === 1 ? singular : many}`;
const migrationPath = './supabase/proposals/004_unified_event_editor.sql';

export function localDateTime(value, zone) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (!zone) return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  } catch { return ''; }
}

export function dateTimeInZone(date, time, zone) {
  const local = `${date}T${time.slice(0, 5)}`;
  if (!zone) {
    const timestamp = new Date(local);
    return localDateTime(timestamp) === local ? timestamp.toISOString() : null;
  }
  const target = Date.parse(local + 'Z');
  if (!Number.isFinite(target)) return null;
  const candidates = [target - 86400000, target, target + 86400000].flatMap(sample => {
    const offset = Date.parse(localDateTime(sample, zone) + 'Z') - sample;
    const corrected = target - offset;
    return localDateTime(corrected, zone) === local ? [corrected] : [];
  });
  return candidates.length ? new Date(Math.min(...candidates)).toISOString() : null;
}

function dateTimeParts(value, zone) {
  const [date = '', time = ''] = localDateTime(value, zone).split('T');
  return { date, time, invalid: new Set() };
}

const dateTimeKey = (section, field, row) => [section, row || '', field].join(':');

function draftNodeKey(node) {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return '';
  const data = node.dataset;
  return data.draftKey || data.draftSection || data.draftOptional || data.dateTimeGroup
    || (node.classList.contains('event-fields') && draftNodeKey(node.firstElementChild))
    || '';
}

// Keep existing controls connected while updating the surrounding draft sections.
function patchDraftChildren(current, next) {
  const keyed = new Map();
  for (const child of current.childNodes) {
    const key = draftNodeKey(child);
    if (key) keyed.set(key, child);
  }
  let cursor = current.firstChild;
  for (const child of [...next.childNodes]) {
    const key = draftNodeKey(child);
    const candidate = key ? keyed.get(key) : cursor && !draftNodeKey(cursor) && cursor;
    const match = candidate?.nodeName === child.nodeName ? candidate : null;
    if (!match) {
      current.insertBefore(child, cursor);
      continue;
    }
    if (match !== cursor) current.insertBefore(match, cursor);
    cursor = match.nextSibling;
    if (match.nodeType === Node.ELEMENT_NODE) patchDraftElement(match, child);
    else if (match.nodeValue !== child.nodeValue) match.nodeValue = child.nodeValue;
  }
  while (cursor) {
    const obsolete = cursor;
    cursor = cursor.nextSibling;
    obsolete.remove();
  }
}

function patchDraftElement(current, next) {
  const tag = current.tagName;
  const managed = tag === 'INPUT' ? ['value', 'checked'] : tag === 'DETAILS' ? ['open'] : [];
  for (const { name } of [...current.attributes]) {
    if (!managed.includes(name) && !next.hasAttribute(name)) current.removeAttribute(name);
  }
  for (const { name, value } of next.attributes) {
    if (!managed.includes(name) && current.getAttribute(name) !== value) current.setAttribute(name, value);
  }
  if (tag === 'DETAILS' && next.open) current.open = true;
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    if (current.type === 'checkbox') current.checked = next.checked;
    else if (!['file', 'search'].includes(current.type) && !current.hasAttribute('data-inline-field')
      && !current.validity.badInput && current.value !== next.value) current.value = next.value;
    return;
  }
  const selected = tag === 'SELECT' ? next.value : null;
  patchDraftChildren(current, next);
  if (tag === 'SELECT' && current.value !== selected) current.value = selected;
}

export function createEventEditor(dialog, { getClient, getScope, getSetupProjectRef, getImageUploadSettings,
  onSaved, onCancel, onCreateRelated, submissions, onProfile }) {
  const body = dialog.querySelector('.event-editor-body');
  const title = dialog.querySelector('h2');
  const form = dialog.querySelector('form');
  const feedback = dialog.querySelector('[role="status"]');
  const save = dialog.querySelector('button[type="submit"]');
  const closeButton = dialog.querySelector('[data-editor-close]');
  const submitForReview = dialog.querySelector('[data-submit-review]');
  let active = null;

  const isCurrent = work => active === work && dialog.open;
  const say = (message, error = false) => {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
  };

  function rememberOpen(work) {
    for (const details of body.querySelectorAll('[data-draft-section]')) {
      if (details.open) work.expanded.add(details.dataset.draftSection);
      else work.expanded.delete(details.dataset.draftSection);
    }
    for (const details of body.querySelectorAll('[data-draft-optional]')) {
      work.optional.set(details.dataset.draftOptional, details.open);
    }
  }

  function reset() {
    active?.controller.abort();
    for (const url of active?.objectUrls?.values() || []) URL.revokeObjectURL(url);
    active = null;
    if (dialog.open) dialog.close();
    body.replaceChildren();
    say('');
  }

  function close() {
    const work = active;
    if (!work || work.saving) return;
    if (work.committed && work.files.size && !confirm('The event is saved. Close with files still pending upload?')) return;
    if (!work.committed && work.dirty && !confirm('Discard this unsaved event draft?')) return;
    reset();
    if (work.committed) onSaved(work.id, work);
    else onCancel(work.originalId);
  }

  async function open(id = null, action) {
    const client = getClient();
    if (!client || active) return;
    const proposal = submissions && action;
    const research = !submissions && action?.research;
    const work = {
      controller: new AbortController(), originalId: id, id: proposal?.id || (proposal ? crypto.randomUUID() : id || crypto.randomUUID()),
      expanded: new Set(initiallyOpen), optional: new Map(), dateTimes: new Map(), pickerIds: new Map(),
      files: new Map(), filePreviews: new Map(), newUploads: new Map(), manualVenue: Boolean(id),
      manualDefaults: new Set(), dirty: false, saving: false, committed: false, attempt: null,
      client, proposal, objectUrls: new Map(), previews: new Map(),
    };
    active = work;
    title.textContent = id ? 'Edit event' : 'New event';
    save.disabled = true;
    closeButton.disabled = false;
    save.textContent = proposal ? 'Save draft' : 'Save event';
    save.hidden = true;
    if (submitForReview) submitForReview.hidden = true;
    body.innerHTML = '<p>Loading event and registry choices…</p>';
    dialog.showModal();
    try {
      const loaded = proposal ? await submissions.load(work) : await loadEventEditor(client, id, work.controller.signal);
      if (!isCurrent(work)) return;
      Object.assign(work, loaded);
      work.artistGenresByArtist = indexArtistGenres(loaded.directory.artist_genres);
      work.draft = newEventDraft(loaded.snapshot, research ? research.scope : getScope());
      if (proposal) {
        work.draft.event.organization_id = proposal.organization;
        restoreSubmission(work.draft, loaded.changes || {});
        for (const asset of loaded.changes?.artwork || []) work.newUploads.set(asset.id, asset);
        for (const [key, parts] of Object.entries(loaded.changes?.time_parts || {})) {
          work.dateTimes.set(key, { ...parts, invalid: new Set(), incomplete: Boolean(parts.date) !== Boolean(parts.time) });
        }
        work.readOnly = !loaded.editable;
        work.expanded.delete('tickets');
        if (proposal.section) work.expanded.add(proposal.section);
      }
      if (action === 'tours') work.expanded.add('connections');
      if (!loaded.atomicSave) work.draft.matchWebsites = false;
      if (!id && !loaded.changes) {
        if (proposal) {
          const { venue, artist } = submissionOrganizationDefaults(work.directory, proposal.organization);
          if (venue) applyVenue(work, venue.id);
          if (artist) addLink(work, 'lineup', artist.id);
          work.dirty = false;
        } else applyOrganizationDefaults(work);
      }
      if (action === 'cancel-series' && id && !proposal) {
        prepareSeriesCancellation(work.draft, work.snapshot);
        work.dirty = true;
      }
      if (action === 'cancel-event' && id) {
        work.draft.event.status = 'cancelled';
        work.dirty = true;
      }
      if (research) applyResearch(work, research);
      title.textContent = work.draft.event.name ? work.draft.event.name : 'New event';
      say(research ? 'Approved research is prefilled. Check the values before saving to TVTT Core.' : '');
      render(work);
      save.hidden = work.readOnly;
      save.disabled = work.readOnly;
      if (submitForReview) submitForReview.hidden = !proposal || work.readOnly || loaded.state === 'submitted';
      if (proposal) void loadArtworkPreviews(work);
      const focusField = action === 'reschedule' ? 'event_date' : ['cancel-event', 'cancel-series'].includes(action) ? 'cancellation_message' : 'name';
      const focus = proposal?.section ? `[data-draft-section="${CSS.escape(proposal.section)}"] > summary`
        : action === 'tours' ? '[data-draft-section="connections"] > summary' : `[data-field="${focusField}"]`;
      body.querySelector(focus)?.focus();
    } catch (error) {
      if (isCurrent(work)) {
        body.replaceChildren();
        say(error.message, true);
      }
    }
  }

  function applyResearch(work, { target, values, relationships }) {
    if (work.originalId && work.snapshot.event.updated_at !== target.updatedAt) {
      throw new Error('This Core event changed after the research assignment was prepared. Review the current event before applying research.');
    }
    const sections = { event_artists: ['lineup', 'artists'], event_promoters: ['promoters', 'promoters'],
      event_genres: ['genres', 'genres'], ticket_links: ['tickets'] };
    if (!work.atomicSave && Object.keys(relationships).length) {
      throw new Error('The transactional event editor is required to apply approved relationships.');
    }
    for (const [field, ids] of Object.entries(relationships)) {
      const [section, directory] = sections[field];
      const selector = directory ? rowKeys[section] : 'url';
      const current = work.draft[section].map(row => row[selector]).sort();
      if (work.originalId && JSON.stringify(current) !== JSON.stringify([...(target.baseline[field] || [])].sort())) {
        throw new Error('Event relationships changed after this assignment was prepared. Check the current event before applying research.');
      }
      for (const value of ids) {
        if (current.includes(value)) continue;
        if (directory && !work.directory[directory].some(row => row.id === value)) {
          throw new Error('A matched Core record is no longer available.');
        }
        addLink(work, section, directory ? value : crypto.randomUUID());
        if (!directory) Object.assign(work.draft[section].at(-1), { url: value, status: 'unknown' });
      }
      work.expanded.add(section === 'promoters' || section === 'genres' ? 'connections' : section);
    }
    if (values.venue_id && !work.directory.venues.some(row => row.id === values.venue_id)) {
      throw new Error('The matched venue is no longer available.');
    }
    if (!work.originalId) work.draft.event.name = target.name;
    Object.assign(work.draft.event, values);
    work.manualVenue ||= Boolean(values.venue_id);
    for (const field of ['timezone', 'age_restriction']) if (Object.hasOwn(values, field)) work.manualDefaults.add(field);
    work.draft.matchWebsites = false;
    work.dirty = true;
  }

  function registry(work, name) {
    const pending = { artists: 'new_artists', venues: 'new_venues', sources: 'new_sources' }[name];
    return [...work.directory[name], ...(pending ? work.draft[pending] : [])];
  }

  const eventZone = work => work.draft.event.timezone
    || work.directory.venues.find(venue => venue.id === work.draft.event.venue_id)?.timezone
    || (work.proposal ? 'America/Denver' : undefined);

  async function loadArtworkPreviews(work) {
    const assets = work.directory.assets.filter(asset => work.draft.media.some(row => row.asset_id === asset.id)
      && asset.storage_path && asset.mime_type?.startsWith('image/') && !work.previews.has(asset.id));
    await Promise.all(assets.map(async asset => {
      const url = await submissions.preview(work, asset);
      if (url && isCurrent(work)) work.previews.set(asset.id, url);
    }));
    if (assets.length && isCurrent(work) && !work.committed) { rememberOpen(work); render(work); }
  }

  function applyVenue(work, id) {
    const venue = registry(work, 'venues').find(row => row.id === id);
    work.draft.event.venue_id = id || null;
    for (const [field, venueField] of [['timezone', 'timezone'], ['age_restriction', 'default_age_policy']]) {
      if (!work.manualDefaults.has(field) && (work.proposal || !work.originalId || !work.draft.event[field])) {
        work.draft.event[field] = venue?.[venueField] || null;
      }
    }
    if (work.proposal) work.dateTimes.clear();
  }

  function applyOrganizationDefaults(work) {
    if (work.originalId || work.manualVenue) return;
    const venues = associatedVenues(work.directory, work.draft.event.organization_id)
      .filter(venue => venue.activity_status === 'active' || (work.proposal && venue.activity_status === 'unknown'));
    applyVenue(work, venues.length === 1 ? venues[0].id : null);
  }

  const dataset = (section, field, row) =>
    `data-edit-part="${section}" data-field="${field}"${row == null ? '' : ` data-row="${esc(row)}"`}`;

  function render(work) {
    if (!isCurrent(work)) return;
    const { draft, directory, snapshot } = work;
    const e = draft.event;
    const pickers = new Map();
    function input(section, key, name, value, { type = 'text', choices, row, min, max, step, placeholder } = {}) {
      const data = dataset(section, key, row);
      const prompt = esc(name);
      const fieldKey = `data-draft-key="${esc(dateTimeKey(section, key, row))}"`;
      if (choices) return `<label ${fieldKey}>${prompt}<select ${data}>${choices.map(item => {
        const [v, name] = typeof item === 'string' ? [item, label(item)] : item;
        return `<option value="${esc(v)}" ${value === v ? 'selected' : ''}>${esc(name)}</option>`;
      }).join('')}</select></label>`;
      if (type === 'textarea') return `<label ${fieldKey} class="full-field">${prompt}<textarea rows="2" ${data}>${esc(value)}</textarea></label>`;
      if (type === 'checkbox') return `<label ${fieldKey} class="checkbox"><input type="checkbox" ${data} ${value ? 'checked' : ''}> ${prompt}</label>`;
      if (type === 'datetime-local') {
        const id = dateTimeKey(section, key, row);
        const parts = work.dateTimes.get(id) || dateTimeParts(value, eventZone(work));
        return `<fieldset class="draft-date-time" data-date-time-group="${esc(id)}"><legend>${prompt}</legend>
          <label>Date<input type="date" ${data} data-date-time-part="date" value="${esc(parts.date)}" aria-label="${prompt} date"></label>
          <label>Time<input type="time" ${data} data-date-time-part="time" value="${esc(parts.time)}" aria-label="${prompt} time"></label>
        </fieldset>`;
      }
      return `<label ${fieldKey}>${prompt}<input type="${type}" ${data} value="${esc(value)}"${min == null ? '' : ` min="${min}"`}
        ${max == null ? '' : ` max="${max}"`}${step == null ? '' : ` step="${step}"`}
        ${placeholder ? ` placeholder="${esc(placeholder)}"` : ''}></label>`;
    }
    const event = (key, name, options) => input('event', key, name, e[key], options);
    const field = (section, row, key, name, options = {}) => input(section, key, name, row[key],
      { ...options, row: row[rowKeys[section]] });
    const enumField = (section, row, key, name, table) => field(section, row, key, name, { choices: choice(table, key) });
    const grid = (...content) => `<div class="event-fields">${content.join('')}</div>`;
    const fold = (title, content, open = false, key = title) => `<details class="draft-optional"
      data-draft-optional="${esc(key)}" ${open || work.optional.get(key) ? 'open' : ''}>
      <summary>${esc(title)}</summary>${content}</details>`;
    function picker(name, values, attributes, selected = '', priority = [], emptyLabel = 'Choose…', creation = null, artistPicker = false) {
      if (!work.pickerIds.has(attributes)) work.pickerIds.set(attributes, `draft-picker-${work.pickerIds.size}`);
      const id = work.pickerIds.get(attributes);
      const first = new Set(priority.map(row => row.id));
      const options = values.map(row => ({ id: row.id, name: row.name, text: [row.name || row.title, row.city, row.region,
        ...(first.has(row.id) ? ['Client link'] : [])].filter(Boolean).join(' · ') }))
        .sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id))
          || (artistPicker ? compareArtistNames(a.name, b.name) : a.text.localeCompare(b.text)));
      pickers.set(id, options);
      const query = body.querySelector(`[data-search-picker="${id}"]`)?.value.trim().toLowerCase() || '';
      const matching = options.filter(item => item.id === selected || item.text.toLowerCase().includes(query));
      const searchName = `Search ${name.toLowerCase().replace(/^(add |attach existing )/, '')}`;
      return `<div class="draft-picker" data-draft-key="${id}"><label>${esc(name)}<select id="${id}" ${attributes} ${options.length ? '' : 'disabled'}>
          <option value="">${esc(matching.length ? 'Choose…' : options.length ? 'No matches' : emptyLabel)}</option>${matching.map(item => `<option value="${esc(item.id)}" ${item.id === selected ? 'selected' : ''}>${esc(item.text)}</option>`).join('')}
        </select></label>${options.length > 8 ? `<details class="draft-picker-search">
          <summary>${esc(searchName)}</summary><input type="search" aria-label="${esc(searchName)}" data-search-picker="${id}">
        </details>` : ''}${creation && onCreateRelated ? `<button class="record-link" type="button"
          data-draft-action="create-registry" data-registry-type="${creation.type}" data-link-section="${creation.section}"
          data-registry-picker="${id}">Add new ${creation.label}</button>` : ''}</div>`;
    }
    function addPicker(section, name, registryName, { priority, candidates = registry(work, registryName), emptyLabel } = {}) {
      const key = rowKeys[section];
      const used = new Set(draft[section].map(row => row[key]));
      const labels = { promoters: 'promoter', tours: 'tour', genres: 'genre', assets: 'media asset', websites: 'website' };
      const creation = labels[registryName] ? { type: registryName, label: labels[registryName], section } : null;
      return picker(name, candidates.filter(row => !used.has(row.id)), `data-add-link="${section}"`, '',
        priority, emptyLabel, creation, registryName === 'artists');
    }
    function suggestion(section, rows) {
      if (!rows.length) return '';
      return `<div class="actions draft-actions"><span class="count">Suggested</span>${rows.map(row =>
        `<button type="button" data-draft-action="suggest" data-link-section="${section}" data-target="${esc(row.id)}">Add ${esc(row.name)}</button>`).join('')}</div>`;
    }
    function item(section, row, name, fields, remove = 'Remove from draft') {
      const key = row[rowKeys[section]];
      const profile = { lineup: 'artists', promoters: 'promoters' }[section];
      const heading = profile && onProfile && directory[profile].some(record => record.id === key)
        ? directoryLink(profile, key, name) : esc(name);
      return `<div class="draft-item" data-draft-key="${section}:${esc(key)}"><div class="draft-item-header"><strong>${heading}</strong>
        ${remove ? `<button type="button" data-draft-action="remove" data-link-section="${section}" data-target="${esc(key)}">${remove}</button>` : ''}
        </div>${fields}</div>`;
    }
    function inlineCreate(kind, name) {
      if (work.proposal) return kind === 'sources' ? '' : requestDirectory(name);
      return fold(`Add new ${name}`, `<div class="draft-inline" data-inline-create="${kind}">
        ${grid('<label>Name<input type="text" data-inline-field="name"></label>',
          kind === 'sources' ? '<label>Source URL<input type="url" data-inline-field="url"></label>' :
            '<label>City<input type="text" data-inline-field="city"></label><label>Region<input type="text" data-inline-field="region"></label>',
          kind === 'venues' ? '<label>Timezone<input type="text" data-inline-field="timezone" placeholder="America/Denver"></label><label>Default age policy<input type="text" data-inline-field="default_age_policy"></label>' : '')}
        <button type="button" data-draft-action="create-inline">Add to draft</button>
      </div>`);
    }
    function requestDirectory(kind) {
      return work.proposal ? `<button type="button" class="record-link" data-draft-action="request-directory"
        data-target="${esc(kind)}">Request a missing ${esc(kind)}</button>` : '';
    }
    const directoryActions = (...buttons) => buttons.some(Boolean)
      ? `<div class="draft-directory-actions">${buttons.join('')}</div>` : '';
    const clientVenues = associatedVenues(directory, e.organization_id);
    const clientName = directory.organizations.find(row => row.id === e.organization_id)?.name;
    const artists = associatedArtists(directory, e.organization_id).filter(artist => !draft.lineup.some(row => row.artist_id === artist.id))
      .sort((a, b) => compareArtistNames(a.name, b.name));
    const displayName = (which, id) => {
      const found = registry(work, which).find(row => row.id === id);
      return found?.name || found?.title || 'Linked record';
    };
    const existing = (section, row) => snapshot?.[section]?.some(original => original[rowKeys[section]] === row[rowKeys[section]]);
    const venuePicker = picker('Venue', registry(work, 'venues'), dataset('event', 'venue_id'), e.venue_id, clientVenues);
    const venueProfile = onProfile && e.venue_id && directory.venues.some(venue => venue.id === e.venue_id)
      ? directoryLink('venues', e.venue_id, 'View venue profile') : '';

    const row = (layout, ...fields) => `<div class="event-fields draft-details-row ${layout}">${fields.join('')}</div>`;
    const series = snapshot?.series;
    const cancellingAll = cancellingEntireSeries(draft, snapshot);
    if (!work.proposal) save.textContent = cancellingAll ? 'Cancel entire series' : 'Save event';
    const recurring = draft.frequency !== 'none';
    const schedule = work.proposal || !work.atomicSave ? '' : grid(
      series ? input('settings', 'seriesScope', 'Apply changes to', draft.seriesScope, { choices: [
        ['one', 'This occurrence only'], ['future', 'This and future occurrences'], ['all', 'Entire series'],
      ] }) : '',
      draft.seriesScope === 'one' ? '' : input('settings', 'frequency', 'Repeats', draft.frequency, { choices: [
        ...(series ? [] : [['none', 'Does not repeat']]), 'daily', 'weekly', ['biweekly', 'Every two weeks'],
        'monthly', ['quarterly', 'Every three months'], 'yearly',
      ] }),
      recurring && draft.seriesScope !== 'one'
        ? input('settings', 'seriesUntil', 'Repeat through (optional)', draft.seriesUntil,
          { type: 'date', min: series?.scheduled }) : '',
    ) + (recurring ? `<p class="count" data-draft-key="series-info">${series
      ? esc(`${label(series.frequency)} from ${series.start}${series.until ? ' through ' + series.until : ' · no end date'}. `)
      : 'Leave the end blank to repeat indefinitely. '}
      ${series?.retired ? 'Outside the series dates. Extend the series from an active date to restore it.'
        : draft.seriesScope === 'one' ? 'Edits and cancellations affect only this date.'
        : series && draft.frequency !== series.frequency ? 'The new interval starts at the first date in the selected range. Later bookings move in order.'
        : series ? 'Changed fields and edited lists apply to the selected dates. Shortening the series archives later shows. Notes and URL slugs stay local.'
        : 'The calendar keeps up to three upcoming shows, including the first date. As dates pass, the daily refresh adds the next show until the series ends.'}</p>` : '');
    const details = (work.proposal && clientName ? `<p class="count">Client <strong>${esc(clientName)}</strong></p>` : '') + row('draft-identity',
      event('name', 'Event name'),
      event('event_type', 'Event type', { choices: choice('events', 'event_type') }),
    ) + row('draft-location',
      work.proposal ? '' : picker('Client organization', directory.organizations, dataset('event', 'organization_id'), e.organization_id, [], 'No organizations',
        { type: 'organizations', section: 'organization', label: 'organization' }),
      work.proposal ? `<div class="draft-venue" data-draft-key="venue-controls">${venuePicker}
        ${directoryActions(venueProfile, requestDirectory('venue'))}</div>` : venuePicker,
    ) + (work.proposal ? '' : inlineCreate('venues', 'venue')) + row('draft-schedule',
      event('event_date', 'Event date', { type: 'date' }),
      event('doors_time', 'Doors', { type: 'time' }), event('show_time', 'Show time', { type: 'time' }),
    ) + row('draft-schedule',
      event('status', 'Booking status', { choices: snapshot ? choice('events', 'status').filter(value => !work.proposal || value !== 'archived') : ['pending', ['active', 'Confirmed']] }),
      event('timezone', 'Timezone', { placeholder: 'America/Denver' }), event('age_restriction', 'Age policy'),
    )
      + schedule
      + (series && !series.retired && !work.proposal ? cancellingAll
        ? '<p role="status">Saving will cancel every occurrence, including past dates, and stop future repeats. Records will be kept.</p>'
        : '<button type="button" data-draft-action="cancel-series">Cancel entire series</button>' : '')
      + fold('End date and time', grid(event('end_date', 'End date', { type: 'date' }), event('end_time', 'End time', { type: 'time' })), Boolean(e.end_date || e.end_time))
      + (snapshot && e.event_date && e.event_date !== snapshot.event.event_date
        ? '<p class="count">Saving the changed date keeps the original date in the event history.</p>' : '')
      + (snapshot && e.status === 'cancelled' ? grid(event('cancellation_message', 'Cancellation message', { type: 'textarea' })) : '')
      + (work.proposal && !work.originalId && !work.readOnly
        ? '<button type="button" data-draft-action="find-matches">Check for matching events</button><div class="draft-matches" data-draft-key="matching-events"></div>' : '')
      + (snapshot ? fold('Event history', `<dl class="detail-grid">
        ${[['original_event_date', 'Original event date'], ['confirmed_at', 'Confirmed'],
          ['last_verified_at', 'Last verified'], ['updated_at', 'Last updated']]
          .filter(([key]) => snapshot.event[key])
          .map(([key, name]) => `<div><dt>${name}</dt><dd>${esc(key === 'original_event_date'
            ? snapshot.event[key] : new Date(snapshot.event[key]).toLocaleString())}</dd></div>`).join('')}</dl>`) : '');

    const lineup = suggestion('lineup', artists) + addPicker('lineup', 'Add artist', 'artists', { priority: artists })
      + inlineCreate('artists', 'artist')
      + [...draft.lineup].sort((a, b) => (a.billing_order ?? Infinity) - (b.billing_order ?? Infinity))
        .map(row => item('lineup', row, displayName('artists', row.artist_id), grid(
        enumField('lineup', row, 'role', 'Role', 'event_artists'),
        enumField('lineup', row, 'appearance_status', 'Appearance', 'event_artists'),
        field('lineup', row, 'billing_order', 'Billing order', { type: 'number', min: 1, step: 1 }),
        ...(work.proposal ? [-1, 1].map(step => `<button type="button" data-draft-action="move-lineup"
          data-target="${esc(row.artist_id)}" data-step="${step}">${step < 0 ? 'Move up' : 'Move down'}</button>`) : []),
      ) + fold('Set and announcement times', grid(
        field('lineup', row, 'performance_order', 'Performance order', { type: 'number', min: 1, step: 1 }),
        ...[['set_start_at', 'Set starts'], ['set_end_at', 'Set ends'], ['announcement_at', 'Artist announcement']].map(([key, name]) =>
          field('lineup', row, key, name, { type: 'datetime-local' })),
      )))).join('');

    const pricing = e.admission_type === 'paid' ? grid(
      event('advance_price', 'Advance price', { type: 'number', min: 0, step: '.01' }),
      event('door_price', 'Door price', { type: 'number', min: 0, step: '.01' }),
      event('currency_code', 'Currency code', { placeholder: 'USD' }),
      event('ticket_price_notes', 'Price notes', { type: 'textarea' }),
    ) : e.admission_type === 'donation' ? grid(event('ticket_price_notes', 'Donation notes', { type: 'textarea' })) : '';
    const tickets = grid(event('admission_type', 'Admission', { choices: choice('events', 'admission_type') }),
      event('ticket_status', 'Ticket status', { choices: choice('events', 'ticket_status') }))
      + pricing + (e.ticket_status === 'coming_soon' || e.tickets_on_sale_at
        || work.dateTimes.has(dateTimeKey('event', 'tickets_on_sale_at'))
        ? grid(event('tickets_on_sale_at', 'Tickets go on sale', { type: 'datetime-local' })) : '')
      + '<button type="button" data-draft-action="add" data-link-section="tickets">Add ticket link</button>'
      + draft.tickets.map((row, index) => item('tickets', row, row.label || `Ticket link ${index + 1}`, grid(
        field('tickets', row, 'url', 'Ticket URL', { type: 'url' }),
        field('tickets', row, 'label', 'Label'), field('tickets', row, 'provider', 'Provider'),
        enumField('tickets', row, 'ticket_type', 'Ticket type', 'ticket_links'),
        enumField('tickets', row, 'status', 'Availability', 'ticket_links'),
        field('tickets', row, 'is_primary', 'Primary ticket link', { type: 'checkbox' }),
        field('tickets', row, 'is_public', 'Show on approved websites', { type: 'checkbox' }),
      ) + fold('Sale dates and ticket price', grid(
        field('tickets', row, 'sale_start_at', 'Sale starts', { type: 'datetime-local' }),
        field('tickets', row, 'sale_end_at', 'Sale ends', { type: 'datetime-local' }),
        field('tickets', row, 'price', 'Ticket price', { type: 'number', min: 0, step: '.01' }),
        field('tickets', row, 'currency_code', 'Currency code', { placeholder: 'USD' }),
        field('tickets', row, 'display_order', 'Display order', { type: 'number', min: 1, step: 1 }),
      ), row.status === 'coming_soon' || Boolean(row.sale_start_at || row.sale_end_at), `ticket-${row.id}`),
      existing('tickets', row) ? (row.status === 'inactive' ? '' : 'Mark inactive') : undefined)).join('');
    const promoters = addPicker('promoters', 'Add promoter', 'promoters') + requestDirectory('promoter')
      + draft.promoters.map(row => item('promoters', row, displayName('promoters', row.promoter_id), grid(
        enumField('promoters', row, 'role', 'Promoter role', 'event_promoters'),
        field('promoters', row, 'display_order', 'Display order', { type: 'number', min: 1, step: 1 }),
      ))).join('');
    const descriptions = grid(
      event('short_description', 'Short description', { type: 'textarea' }), event('description', 'Full description', { type: 'textarea' }),
      event('info_url', work.proposal ? 'Official event or announcement URL' : 'Event information URL', { type: 'url' }),
      event('facebook_event_url', 'Facebook event URL', { type: 'url' }),
      event('age_restriction_notes', 'Age policy notes', { type: 'textarea' }),
    ) + fold('Search and website details', grid(event('seo_title', 'SEO title'),
      event('seo_description', 'SEO description', { type: 'textarea' }), event('slug', 'Website slug', { placeholder: 'Generated when blank on a new event' }),
      event('display_mode', 'Display mode', { placeholder: 'full' })));
    const media = addPicker('media', 'Attach existing asset', 'assets', { candidates: directory.assets.filter(asset =>
      !work.proposal || !work.newUploads.has(asset.id)) }) +
      `<label class="draft-file" ${work.proposal ? 'data-artwork-drop' : ''}>${work.proposal ? 'Drop artwork here or choose files' : 'Add promotional files'}
        <input type="file" data-draft-files multiple ${work.preparingFiles ? 'disabled' : ''} accept="${Object.keys(eventUploadExtensions).join(',')}"></label>
        <p class="count">Export SVG files as PNG for upload.</p>`
      + (work.proposal ? fold('Add an external image URL', `<div class="draft-inline">
        <label>Image URL<input type="url" data-inline-field="external_url"></label>
        <button type="button" data-draft-action="add-image-url">Add image</button></div>`) : '')
      + draft.media.map(row => {
        const upload = work.newUploads.get(row.asset_id);
        const prepared = work.filePreviews.get(row.asset_id);
        const preserve = prepared && work.files.get(row.asset_id) === prepared.original;
        const asset = directory.assets.find(entry => entry.id === row.asset_id);
        const pending = asset?.status === 'needed' && asset.storage_path?.startsWith(
          `control-room/${work.proposal ? 'submissions' : 'event-drafts'}/${work.id}/`);
        const image = work.objectUrls.get(row.asset_id) || work.previews.get(row.asset_id) || httpUrl(upload?.external_url || asset?.external_url);
        const artworkFields = upload && work.proposal ? grid(
          input('artwork', 'asset_type', 'Artwork type', upload.asset_type, { choices: ['flyer','social_graphic','photo','logo','document','other'], row: row.asset_id }),
          input('artwork', 'alt_text', 'Image alt text', upload.alt_text, { row: row.asset_id }),
          input('artwork', 'credit_text', 'Artwork credit', upload.credit_text, { row: row.asset_id }))
          : upload?.mime_type?.startsWith('image/')
            ? grid(input('artwork', 'credit_text', 'Artwork credit', upload.credit_text, { row: row.asset_id })) : '';
        const fields = grid(work.proposal ? '' : field('media', row, 'usage_role', 'Usage role'),
          field('media', row, 'is_primary', work.proposal ? 'Primary artwork' : 'Primary for this role', { type: 'checkbox' }));
        return item('media', row, upload?.title || asset?.title || 'Attached asset',
          (image ? `<img class="draft-artwork-preview" src="${esc(image)}" alt="${esc(upload?.alt_text || asset?.alt_text || 'Artwork preview')}" loading="lazy" referrerpolicy="no-referrer">` : '')
          + fields + artworkFields + (prepared ? `<p class="count" role="status">${esc(imageUploadDetails(prepared, preserve))}</p>` : '')
          + (prepared && prepared.file !== prepared.original ? `<label class="image-upload-option">
              <input type="checkbox" data-preserve-image="${esc(row.asset_id)}" ${preserve ? 'checked' : ''}> Preserve original quality</label>
              ${preserve ? '' : `<a class="record-link" href="${esc(image)}" download="${esc(prepared.file.name)}">Download optimized file</a>`}` : '')
          + (pending && !work.files.has(row.asset_id)
            ? `<label>Resume pending upload<input type="file" data-resume-upload="${esc(row.asset_id)}" ${work.preparingFiles ? 'disabled' : ''}></label>`
            : work.files.has(row.asset_id) ? '<p class="count">Uploads when you save.</p>' : ''), 'Detach artwork');
      }).join('');

    const tours = eligibleTours(directory, draft);
    const directGenres = new Set(draft.genres.map(row => row.genre_id));
    const lineupGenres = [...lineupGenreIds(draft.lineup, work.artistGenresByArtist)]
      .filter(id => !directGenres.has(id)).map(id => displayName('genres', id)).sort((a, b) => a.localeCompare(b));
    const connections = grid(
      addPicker('tours', 'Add tour', 'tours', {
        candidates: work.proposal ? directory.tours : tours, priority: tours,
        emptyLabel: directory.tours.length ? 'All matching tours added' : 'No tours match this event',
      }),
      addPicker('genres', 'Add genre', 'genres'),
    )
      + directoryActions(requestDirectory('tour'), requestDirectory('genre'))
      + draft.tours.map(row => item('tours', row, displayName('tours', row.tour_id),
        grid(field('tours', row, 'is_primary', 'Primary tour', { type: 'checkbox' })))).join('')
      + draft.genres.map(row => item('genres', row, displayName('genres', row.genre_id), '')).join('')
      + (lineupGenres.length ? `<div><h3>Genres from lineup</h3><p>${lineupGenres.map(esc).join(' · ')}</p></div>` : '');
    const publishing = grid(event('announcement_at', 'Event announcement', { type: 'datetime-local' }),
      snapshot ? event('publication_status', 'Overall website approval', { choices: choice('events', 'publication_status') })
        : '<p class="count">New events start private. Website destinations start as drafts.</p>',
      input('settings', 'matchWebsites', 'Match websites when saving', draft.matchWebsites, { type: 'checkbox' }))
      + suggestion('publications', suggestedWebsites(directory, draft))
      + addPicker('publications', 'Add website destination', 'websites')
      + draft.publications.map(row => item('publications', row, displayName('websites', row.website_id), grid(
        existing('publications', row) ? enumField('publications', row, 'status', 'Website approval', 'event_publications') : '<p class="count">Draft destination</p>',
        field('publications', row, 'publish_at', 'Publish at', { type: 'datetime-local' }),
        field('publications', row, 'unpublish_at', 'Unpublish at', { type: 'datetime-local' }),
        field('publications', row, 'is_featured', 'Featured', { type: 'checkbox' }),
      ) + fold('Website overrides', grid(
        ...[['title_override','Title'], ['short_description_override','Short description'], ['description_override','Description'],
          ['seo_title_override','SEO title'], ['seo_description_override','SEO description'], ['slug_override','Slug'],
          ['ticket_label_override','Ticket label'], ['display_mode_override','Display mode']].map(([key, name]) =>
          field('publications', row, key, name, { type: key.includes('description') ? 'textarea' : 'text' })),
        picker('Primary asset override', draft.media.map(link => ({
          id: link.asset_id, name: work.newUploads.get(link.asset_id)?.title || displayName('assets', link.asset_id),
        })), dataset('publications', 'primary_asset_id', row.website_id), row.primary_asset_id),
      ), false, `website-${row.website_id}`), existing('publications', row) ? (row.status === 'unpublished' ? '' : 'Mark unpublished') : undefined)).join('');
    const research = grid(event('verification_status', 'Event verification', { choices: choice('events', 'verification_status') }))
      + '<div class="actions draft-actions"><button type="button" data-draft-action="add" data-link-section="research">Add verification</button><button type="button" data-draft-action="add" data-link-section="notes">Add private note</button></div>'
      + inlineCreate('sources', 'source')
      + draft.research.map(row => item('research', row, row.field_name || 'Verification', grid(
        field('research', row, 'field_name', 'Field or topic'),
        enumField('research', row, 'result', 'Result', 'verification_records'),
        picker('Source', registry(work, 'sources'), dataset('research', 'source_id', row.id), row.source_id),
        field('research', row, 'previous_value', 'Previous information'),
        field('research', row, 'observed_value', 'Observed information'),
        field('research', row, 'notes', 'Notes', { type: 'textarea' }),
        field('research', row, 'resolution_notes', 'Resolution', { type: 'textarea' }),
      ), existing('research', row) ? '' : undefined)).join('')
      + draft.notes.map(row => item('notes', row, row.title || 'Private note', grid(
        field('notes', row, 'title', 'Note title'), enumField('notes', row, 'note_type', 'Note type', 'internal_notes'),
        field('notes', row, 'body', 'Private note', { type: 'textarea' }),
        field('notes', row, 'is_pinned', 'Pinned', { type: 'checkbox' }),
      ), existing('notes', row) ? '' : undefined)).join('');
    const summaries = {
      details: e.event_date || 'Date to be set', lineup: plural(draft.lineup.length, 'artist'),
      tickets: plural(draft.tickets.length, 'ticket link'), promoters: plural(draft.promoters.length, 'promoter'),
      descriptions: e.description || e.short_description ? 'Description added' : '', media: plural(draft.media.length, 'asset'),
      connections: `${plural(draft.tours.length, 'tour')} · ${plural(directGenres.size + lineupGenres.length, 'genre')}`,
      publishing: plural(draft.publications.length, 'destination'),
      research: `${plural(draft.research.length, 'verification')} · ${plural(draft.notes.length, 'note')}`,
    };
    const sections = { details, lineup, tickets, promoters, descriptions, media, connections, publishing, research };
    if (work.proposal) {
      if (['karaoke','open_mic','private_event','other'].includes(e.event_type) && !draft.lineup.length) work.expanded.delete('lineup');
      sections.publishing = grid(event('announcement_at', 'Event announcement', { type: 'datetime-local' }));
      sections.research = grid(
        input('settings','submission_note','Private submission notes', draft.submission_note, { type: 'textarea' }),
        input('settings','directory_request','Request missing artists, venues, promoters, tours or genres', draft.directory_request, { type: 'textarea' }))
        + '<p class="count">Include the name, location, or a link if you know it. TVTT receives the request when you submit.</p>';
    }
    const setupProject = getSetupProjectRef();
    const setupTools = setupProject ? `<button type="button" data-draft-action="copy-setup">Copy setup SQL</button>
        <a href="${migrationPath}" download>Download setup SQL</a>
        <a href="https://supabase.com/dashboard/project/${esc(setupProject)}/sql/new" target="_blank" rel="noopener noreferrer">Open Supabase SQL Editor</a>` : '';
    const template = document.createElement('template');
    template.innerHTML = (work.atomicSave ? '' : `<details class="draft-setup" data-draft-key="setup"><summary>Enable saving complete event drafts</summary>
      <p>The full event draft can be assembled here. Saving links together requires the proposed event migration in TVTT Core.</p>
      <div class="actions">${setupTools}
        <button type="button" data-draft-action="check-setup">Check setup</button></div></details>`)
      + `<p class="count">Announcement and sale times use ${esc(eventZone(work) || Intl.DateTimeFormat().resolvedOptions().timeZone)}.</p>`
      + Object.entries(sections).map(([key, content]) => `<details class="draft-section" data-draft-section="${key}" ${work.expanded.has(key) ? 'open' : ''}>
        <summary><strong>${work.proposal && key === 'research' ? 'Private notes and directory requests'
          : work.proposal && key === 'media' ? 'Artwork and promotional media' : sectionTitles[key]}</strong><span>${esc(summaries[key])}</span></summary><div>${content}</div></details>`).join('');
    patchDraftChildren(body, template.content);
    if (work.readOnly) for (const field of body.querySelectorAll('input,textarea,select,button:not([data-directory-record])')) field.disabled = true;
    work.pickers = pickers;
    save.disabled = Boolean(work.preparingFiles);
    if (submitForReview) submitForReview.disabled = save.disabled;
  }

  function addLink(work, section, id) {
    const rows = work.draft[section];
    const key = rowKeys[section];
    if (!rows || !id || rows.some(row => row[key] === id)) return;
    const defaults = {
      lineup: { role: 'performer', appearance_status: 'pending', billing_order: Math.max(0, ...work.draft.lineup.map(row => row.billing_order || 0)) + 1 },
      tickets: { ticket_type: 'general', status: work.proposal ? 'unknown' : 'available', is_public: Boolean(work.proposal), is_primary: false },
      promoters: { role: 'promoter' }, tours: { is_primary: false }, media: { usage_role: 'general', is_primary: false },
      publications: { status: 'draft', is_featured: false }, notes: { note_type: 'general', is_pinned: false },
      research: { result: 'needs_review' },
    };
    rows.push({ [key]: id, ...defaults[section] });
    if (work.proposal && section === 'media') {
      rows.at(-1).usage_role = 'general';
      rows.at(-1).is_primary = !rows.slice(0, -1).some(row => row.is_primary && row.usage_role === 'general');
      void loadArtworkPreviews(work);
    }
    work.dirty = true;
  }

  function refreshSection(work, element) {
    const section = element.closest('[data-draft-section]')?.dataset.draftSection;
    const focused = document.activeElement;
    rememberOpen(work);
    render(work);
    if (section && !focused?.isConnected) body.querySelector(`[data-draft-section="${section}"] > summary`)?.focus({ preventScroll: true });
  }

  function updateDateTime(work, input) {
    const { editPart: section, field, row: rowId, dateTimePart: part } = input.dataset;
    const row = section === 'event' ? work.draft.event : work.draft[section].find(item => item[rowKeys[section]] === rowId);
    if (!row) return;
    const id = dateTimeKey(section, field, rowId);
    const zone = eventZone(work);
    const parts = work.dateTimes.get(id) || dateTimeParts(row[field], zone);
    work.dateTimes.set(id, parts);
    if (input.validity.badInput) parts.invalid.add(part);
    else {
      parts.invalid.delete(part);
      parts[part] = input.value;
    }
    parts.incomplete = parts.invalid.size > 0 || Boolean(parts.date) !== Boolean(parts.time);
    parts.nonexistent = false;
    if (!parts.incomplete && parts.date) {
      const entered = `${parts.date}T${parts.time}`;
      const instant = dateTimeInZone(parts.date, parts.time, zone);
      parts.nonexistent = !instant;
      if (instant && localDateTime(row[field], zone) !== entered) row[field] = instant;
    } else if (!parts.incomplete) row[field] = null;
    work.dirty = true;
  }

  function updateField(work, input) {
    const { editPart: part, field: key, row: rowId } = input.dataset;
    if (!part) return;
    const row = part === 'event' ? work.draft.event : part === 'settings' ? work.draft
      : part === 'artwork' ? work.newUploads.get(rowId)
      : work.draft[part]?.find(item => item[rowKeys[part]] === rowId);
    if (!row) return;
    work.dirty = true;
    if (input.validity.badInput) return;
    let value = input.type === 'checkbox' ? input.checked : input.value || null;
    if (input.type === 'number' && value !== null) value = Number(value);
    row[key] = value;
    if (part === 'settings' && key === 'matchWebsites') work.matchTouched = true;
    if (part === 'event' && ['timezone', 'age_restriction'].includes(key)) work.manualDefaults.add(key);
    if (input.type === 'checkbox' && value && key === 'is_primary') {
      for (const old of work.draft[part]) {
        if (old !== row && (part !== 'media' || old.usage_role === row.usage_role)) old.is_primary = false;
      }
      refreshSection(work, input);
    }
  }

  body.addEventListener('input', event => {
    const work = active;
    const input = event.target;
    if (!work?.draft || work.saving || work.committed) return;
    if (input.hasAttribute('data-inline-field')) {
      work.dirty = true;
      return;
    }
    if (input.dataset.dateTimePart) {
      updateDateTime(work, input);
      return;
    }
    if (input.dataset.searchPicker) {
      const element = document.getElementById(input.dataset.searchPicker);
      const current = element.value;
      const query = input.value.toLowerCase().trim();
      const options = work.pickers.get(element.id).filter(row => row.id === current || row.text.toLowerCase().includes(query));
      element.replaceChildren(new Option(options.length ? 'Choose…' : 'No matches', ''), ...options.map(row => new Option(row.text, row.id)));
      element.value = current;
      return;
    }
    if (input.tagName !== 'SELECT') updateField(work, input);
  });

  function setArtworkFile(work, id, file) {
    work.files.set(id, file);
    if (file.type.startsWith('image/')) {
      URL.revokeObjectURL(work.objectUrls.get(id) || '');
      work.objectUrls.set(id, URL.createObjectURL(file));
    }
  }

  function setArtworkMetadata(upload, file) {
    Object.assign(upload, { file_name: file.name, mime_type: file.type, file_size_bytes: file.size });
  }

  async function addArtworkFiles(work, files, element, resumeId) {
    if (!files.length || work.preparingFiles) return;
    const selected = [...files];
    if (element.type === 'file') element.value = '';
    work.preparingFiles = true;
    say('Preparing files…');
    refreshSection(work, element);
    let error = '';
    for (const source of selected) {
      if (!eventUploadExtensions[source.type] || !source.size || (work.proposal && source.size > 20 * 1024 * 1024)) {
        error = work.proposal ? 'Choose a JPEG, PNG, WebP, GIF, or PDF up to 20 MB.' : 'Select a JPEG, PNG, WebP, GIF, or PDF.';
        continue;
      }
      const id = resumeId || crypto.randomUUID();
      const reserved = resumeId && (work.newUploads.get(id) || work.directory.assets.find(asset => asset.id === id));
      const matchesReservation = file => reserved?.mime_type === file.type && Number(reserved.file_size_bytes) === file.size;
      const prepared = matchesReservation(source) ? null : await prepareImageUpload(source, getImageUploadSettings?.());
      if (!isCurrent(work)) return;
      const file = prepared?.file ?? source;
      if (resumeId) {
        if (!work.draft.media.some(row => row.asset_id === id)) continue;
        if (!matchesReservation(file)) {
          error = 'Select the prepared upload file, or retry with the original file in the same browser.';
          continue;
        }
      } else {
        if (work.proposal && file.size > 20 * 1024 * 1024) {
          error = 'The prepared artwork exceeds 20 MB.';
          continue;
        }
        const upload = { id, title: source.name.replace(/\.[^.]+$/, '').slice(0, 255) || source.name,
          asset_type: source.type === 'application/pdf' ? 'document' : 'flyer' };
        setArtworkMetadata(upload, file);
        work.newUploads.set(id, upload);
        if (source.type.startsWith('image/')) work.filePreviews.set(id, prepared);
        addLink(work, 'media', id);
      }
      setArtworkFile(work, id, file);
      work.dirty = true;
    }
    work.preparingFiles = false;
    refreshSection(work, element);
    say(error || 'File added to draft.', Boolean(error));
  }

  body.addEventListener('dragover', event => {
    if (event.target.closest('[data-artwork-drop]') && !active?.readOnly) event.preventDefault();
  });
  body.addEventListener('drop', event => {
    const target = event.target.closest('[data-artwork-drop]');
    const work = active;
    if (!target || !work?.draft || work.readOnly || work.saving || work.committed) return;
    event.preventDefault();
    void addArtworkFiles(work, event.dataTransfer.files, target);
  });

  body.addEventListener('change', event => {
    const work = active;
    const input = event.target;
    if (!work?.draft || work.saving || work.committed) return;
    if (input.dataset.dateTimePart) {
      updateDateTime(work, input);
      return;
    }
    if (input.type === 'date' || input.type === 'time') {
      updateField(work, input);
      return;
    }
    if (input.hasAttribute('data-draft-files') || input.dataset.resumeUpload) {
      void addArtworkFiles(work, input.files, input, input.dataset.resumeUpload);
      return;
    }
    if (input.dataset.preserveImage) {
      const id = input.dataset.preserveImage;
      const prepared = work.filePreviews.get(id);
      if (!prepared) return;
      const file = input.checked ? prepared.original : prepared.file;
      setArtworkFile(work, id, file);
      setArtworkMetadata(work.newUploads.get(id), file);
      work.dirty = true;
      refreshSection(work, input);
      return;
    }
    if (input.tagName !== 'SELECT') return;
    if (input.dataset.editPart === 'settings') {
      updateField(work, input);
      refreshSection(work, input);
      return;
    }
    if (input.dataset.editPart === 'artwork') { updateField(work, input); return; }
    if (input.dataset.addLink) addLink(work, input.dataset.addLink, input.value);
    else if (input.dataset.editPart) {
      const section = input.dataset.editPart;
      const key = input.dataset.field;
      if (section === 'event') {
        if (key === 'venue_id') { work.manualVenue = true; applyVenue(work, input.value); }
        else {
          work.draft.event[key] = input.value || null;
          if (key === 'organization_id') applyOrganizationDefaults(work);
        }
      } else {
        const row = work.draft[section].find(row => row[rowKeys[section]] === input.dataset.row);
        row[key] = input.value || null;
      }
      work.dirty = true;
    } else return;
    refreshSection(work, input);
  });

  async function checkSetup(work, button) {
    button.disabled = true;
    try {
      const loaded = await loadEventEditor(work.client, work.originalId, work.controller.signal);
      if (!isCurrent(work)) return;
      if (!loaded.atomicSave) { say('Complete event saving is still awaiting database setup.', true); return; }
      if (work.originalId && !sameEventSnapshot(work.snapshot, loaded.snapshot)) {
        say('The saved event changed during setup. Keep this draft open to review your edits before reopening the event.', true);
        return;
      }
      rememberOpen(work);
      Object.assign(work, loaded);
      if (!work.originalId && !work.matchTouched) work.draft.matchWebsites = true;
      render(work);
      say('Complete event saving is ready. Your draft is still here.');
    } catch (error) {
      if (isCurrent(work)) say(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  async function copySetup(work) {
    try {
      const response = await fetch(migrationPath, { signal: work.controller.signal });
      if (!response.ok) throw new Error();
      const sql = await response.text();
      if (!isCurrent(work)) return;
      await navigator.clipboard.writeText(sql);
      if (isCurrent(work)) say('Setup SQL copied.');
    } catch {
      if (isCurrent(work)) say('Use Download setup SQL to get the migration file.', true);
    }
  }

  body.addEventListener('click', event => {
    const profile = event.target.closest('[data-directory-record]');
    if (profile && active?.proposal) {
      onProfile?.(profile.dataset.directoryTable, profile.dataset.directoryRecord, {
        organization: active.proposal.organization, event: active.event_id,
      });
      return;
    }
    const button = event.target.closest('[data-draft-action]');
    const work = active;
    if (!button || !work?.draft || work.saving || work.committed) return;
    const { draftAction: action, linkSection: section, target } = button.dataset;
    if (action === 'cancel-series' && !work.proposal && !work.readOnly) {
      prepareSeriesCancellation(work.draft, work.snapshot);
      work.dirty = true;
      refreshSection(work, button);
      body.querySelector('[data-field="cancellation_message"]')?.focus();
      return;
    }
    if (action === 'request-directory') {
      const panel = body.querySelector('[data-draft-section="research"]');
      panel.open = true;
      const input = panel.querySelector('[data-field="directory_request"]');
      if (!input.value.trim()) input.placeholder = 'Enter the missing ' + target + ' name and any details.';
      input.focus();
      return;
    }
    if (action === 'find-matches') {
      button.disabled = true;
      void submissions.matches(work, button.nextElementSibling).catch(error => {
        if (isCurrent(work)) say(error.message, true);
      }).finally(() => { button.disabled = false; });
      return;
    }
    if (action === 'check-setup') { void checkSetup(work, button); return; }
    if (action === 'copy-setup') { void copySetup(work); return; }
    if (action === 'create-registry') {
      const type = button.dataset.registryType;
      const name = body.querySelector(`[data-search-picker="${button.dataset.registryPicker}"]`)?.value.trim() || '';
      onCreateRelated?.(type, {
        organizationId: work.draft.event.organization_id, name,
        onCreated(row) {
          if (!isCurrent(work)) return;
          work.directory[type].push(row);
          if (section === 'organization') {
            work.draft.event.organization_id = row.id;
            applyOrganizationDefaults(work);
            work.dirty = true;
          } else addLink(work, section, row.id);
          refreshSection(work, button);
        },
      });
      return;
    }
    if (action === 'add-image-url') {
      const input = button.closest('.draft-inline').querySelector('input');
      const url = httpUrl(input.value.trim());
      if (!url) { say('Enter a valid HTTP or HTTPS image URL.', true); input.focus(); return; }
      const id = crypto.randomUUID();
      work.newUploads.set(id, { id, title: 'External artwork', asset_type: 'flyer', external_url: url });
      addLink(work, 'media', id);
      input.value = '';
    } else if (action === 'move-lineup') {
      const rows = [...work.draft.lineup].sort((a, b) => (a.billing_order ?? Infinity) - (b.billing_order ?? Infinity));
      const index = rows.findIndex(row => row.artist_id === target);
      const next = index + Number(button.dataset.step);
      if (!rows[next]) return;
      [rows[index], rows[next]] = [rows[next], rows[index]];
      rows.forEach((row, order) => { row.billing_order = order + 1; });
      work.dirty = true;
    } else if (action === 'add' || action === 'suggest') addLink(work, section, target || crypto.randomUUID());
    else if (action === 'remove') {
      const key = rowKeys[section];
      const original = work.snapshot?.[section]?.find(row => row[key] === target);
      if (original && ['tickets', 'publications'].includes(section)) {
        const row = work.draft[section].find(row => row[key] === target);
        row.status = section === 'tickets' ? 'inactive' : 'unpublished';
        if (section === 'tickets') row.is_primary = false;
      } else {
        work.draft[section] = work.draft[section].filter(row => row[key] !== target);
        for (const id of work.dateTimes.keys()) {
          if (id.startsWith(`${section}:${target}:`)) work.dateTimes.delete(id);
        }
      }
      if (section === 'media') {
        work.files.delete(target);
        work.filePreviews.delete(target);
        work.newUploads.delete(target);
        URL.revokeObjectURL(work.objectUrls.get(target) || '');
        work.objectUrls.delete(target);
        for (const publication of work.draft.publications) {
          if (publication.primary_asset_id === target) publication.primary_asset_id = null;
        }
      }
      work.dirty = true;
    } else if (action === 'create-inline') {
      const panel = button.closest('[data-inline-create]');
      const kind = panel.dataset.inlineCreate;
      const data = Object.fromEntries([...panel.querySelectorAll('[data-inline-field]')].map(input =>
        [input.dataset.inlineField, input.value.trim() || null]));
      const slug = eventSlug(data.name || '');
      if (!data.name || (kind !== 'sources' && !slug) || (data.url && !httpUrl(data.url))) {
        say('Enter a name and a valid source URL, if supplied.', true);
        return;
      }
      const id = crypto.randomUUID();
      if (kind === 'sources') {
        work.draft.new_sources.push({ id, title: data.name, url: data.url });
        const unresolved = work.draft.research.find(item => !item.source_id && !item.event_id);
        if (unresolved) unresolved.source_id = id;
        else work.draft.research.push({ id: crypto.randomUUID(), source_id: id, result: 'needs_review' });
      } else {
        work.draft[`new_${kind}`].push({ id, slug, ...data });
        if (kind === 'artists') addLink(work, 'lineup', id);
        else { work.manualVenue = true; applyVenue(work, id); }
      }
      for (const input of panel.querySelectorAll('[data-inline-field]')) input.value = '';
      work.dirty = true;
    }
    say('');
    refreshSection(work, button);
  });

  async function submit(work, review = false) {
    if (!work?.draft || work.readOnly || work.preparingFiles || work.saving || !getClient()) return;
    if (!work.committed) {
      const invalidInput = [...body.querySelectorAll('input[data-field]:not([data-date-time-part])')]
        .find(input => input.validity.badInput);
      const pendingInline = [...body.querySelectorAll('[data-inline-field]')].find(input => input.value.trim());
      if (invalidInput || pendingInline) {
        const field = invalidInput || pendingInline;
        for (let parent = field.parentElement; parent && parent !== body; parent = parent.parentElement) {
          if (parent.tagName === 'DETAILS') parent.open = true;
        }
        say(invalidInput ? 'Finish entering the highlighted field before saving.'
          : 'Add the unfinished record to this draft, or clear its fields before saving.', true);
        field.focus();
        return;
      }
      for (const [id, parts] of work.dateTimes) {
        if (!parts.incomplete && !parts.nonexistent) continue;
        if (work.proposal && !review && work.state !== 'submitted' && parts.incomplete && !parts.invalid.size) continue;
        const group = body.querySelector(`[data-date-time-group="${CSS.escape(id)}"]`);
        if (!group) continue;
        for (let parent = group.parentElement; parent && parent !== body; parent = parent.parentElement) {
          if (parent.tagName === 'DETAILS') parent.open = true;
        }
        const name = group.querySelector('legend').textContent;
        say(parts.nonexistent ? `Choose a valid local time for “${name}”.` : `Complete both the date and time for “${name}”, or clear both.`, true);
        const missing = !parts.date || parts.invalid.has('date') ? 'date' : 'time';
        group.querySelector(`[data-date-time-part="${missing}"]`).focus();
        return;
      }
      const problem = validateEventDraft(work.draft, work.snapshot, {
        submission: Boolean(work.proposal), incomplete: Boolean(work.proposal && !review && work.state !== 'submitted'),
      });
      if (problem) {
        body.querySelector(`[data-draft-section="${problem[0]}"]`).open = true;
        say(problem[1], true);
        return;
      }
    }
    const payload = work.proposal
      ? serializeSubmission(work.draft, work.snapshot, [...work.newUploads.values()])
      : serializeEventDraft(work.draft, work.snapshot, [...work.newUploads.values()].map(({ credit_text, ...upload }) => upload));
    if (work.proposal) {
      const partialTimes = [...work.dateTimes].filter(([, parts]) => parts.incomplete);
      if (partialTimes.length) payload.time_parts = Object.fromEntries(partialTimes
        .map(([key, { date, time }]) => [key, { date, time }]));
    }
    if (!work.committed && payload.recurrence?.scope === 'all' && payload.event.status === 'cancelled'
      && !confirm('Cancel every occurrence of “' + work.draft.event.name + '”, including past dates, and stop future repeats? This will also save any other changes in this draft.')) return;
    if (!work.committed && !work.atomicSave && (hasRelatedChanges(payload) || work.files.size)) {
      const setup = body.querySelector('.draft-setup');
      if (setup) setup.open = true;
      say('This draft includes linked records. Apply the event save migration before saving the full draft.', true);
      return;
    }
    work.saving = true;
    save.disabled = true;
    if (submitForReview) submitForReview.disabled = true;
    closeButton.disabled = true;
    body.inert = true;
    try {
      if (!work.committed) {
        say('Saving event…');
        if (work.atomicSave) {
          const content = JSON.stringify(payload);
          if (work.attempt?.content !== content) work.attempt = { id: crypto.randomUUID(), content };
          if (work.proposal) work.revision = await submissions.save(work, payload);
          else await saveEventWorkspace(work.client, work.id, work.snapshot?.revision || null, work.attempt.id, payload);
        } else await saveBasicEvent(work.client, work.id, work.snapshot?.event, payload.event);
        if (!isCurrent(work)) return;
        work.committed = true;
        work.dirty = false;
      }
      if (work.proposal && review) work.submitPending = true;
      const total = work.files.size;
      let uploaded = 0;
      for (const [id, file] of work.files) {
        say(`Uploading ${++uploaded} of ${total} · ${file.name}…`);
        if (work.proposal) await submissions.upload(work, id, file);
        else await finishEventUpload(work.client, work.id, id, file, work.newUploads.get(id)?.credit_text);
        if (!isCurrent(work)) return;
        work.files.delete(id);
      }
      if (work.proposal && work.submitPending) {
        await submissions.send(work);
        work.state = 'submitted';
      }
      reset();
      await onSaved(work.id, work);
    } catch (error) {
      if (isCurrent(work)) {
        say(error.message, true);
        if (work.committed && work.files.size) {
          body.innerHTML = '<p>The event and its links are saved. Pending files stay private. Retry here, or reopen the event and select the prepared upload file or the original file in the same browser.</p>';
          save.textContent = 'Retry uploads';
        } else if (work.committed && work.proposal) {
          work.committed = false;
          work.submitPending = false;
        }
      }
    } finally {
      if (isCurrent(work)) {
        work.saving = false;
        save.disabled = false;
        if (submitForReview) submitForReview.disabled = false;
        closeButton.disabled = false;
      }
      body.inert = false;
    }
  }

  form.addEventListener('submit', event => { event.preventDefault(); void submit(active, event.submitter === submitForReview); });
  closeButton.addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });

  return { open, reset, hasDraft: () => Boolean(active?.dirty || active?.committed && active.files.size) };
}
