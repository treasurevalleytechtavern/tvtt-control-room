import { loadEventEditor, saveEventWorkspace, saveBasicEvent, eventUploadExtensions, finishEventUpload } from './core.mjs';
import { associatedArtists, associatedVenues, eligibleTours, suggestedWebsites, eventSlug, hasRelatedChanges,
  newEventDraft, rowKeys, sameEventSnapshot, serializeEventDraft, validateEventDraft } from './event-draft.mjs';
import { httpUrl, indexArtistGenres, label, lineupGenreIds } from './domain.mjs';
import { recordTypes } from './record-fields.mjs';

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

function localDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return '';
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

export function createEventEditor(dialog, { getClient, getScope, getSetupProjectRef, onSaved, onCancel, onCreateRelated }) {
  const body = dialog.querySelector('.event-editor-body');
  const title = dialog.querySelector('h2');
  const form = dialog.querySelector('form');
  const feedback = dialog.querySelector('[role="status"]');
  const save = dialog.querySelector('button[type="submit"]');
  const closeButton = dialog.querySelector('[data-editor-close]');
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
    if (work.committed) onSaved(work.id);
    else onCancel(work.originalId);
  }

  async function open(id = null, action) {
    const client = getClient();
    if (!client || active) return;
    const work = {
      controller: new AbortController(), originalId: id, id: id || crypto.randomUUID(),
      expanded: new Set(initiallyOpen), optional: new Map(), files: new Map(), newUploads: new Map(), manualVenue: Boolean(id),
      manualDefaults: new Set(), dirty: false, saving: false, committed: false, attempt: null,
      client,
    };
    active = work;
    title.textContent = id ? 'Edit event' : 'New event';
    save.disabled = true;
    closeButton.disabled = false;
    save.textContent = 'Save event';
    body.innerHTML = '<p>Loading event and registry choices…</p>';
    dialog.showModal();
    try {
      const loaded = await loadEventEditor(client, id, work.controller.signal);
      if (!isCurrent(work)) return;
      Object.assign(work, loaded);
      work.artistGenresByArtist = indexArtistGenres(loaded.directory.artist_genres);
      work.draft = newEventDraft(loaded.snapshot, getScope());
      if (action === 'tours') work.expanded.add('connections');
      if (!loaded.atomicSave) work.draft.matchWebsites = false;
      if (!id) applyOrganizationDefaults(work);
      if (action === 'cancel-event' && id) {
        work.draft.event.status = 'cancelled';
        work.dirty = true;
      }
      title.textContent = id ? `Edit ${work.draft.event.name}` : 'New event';
      say('');
      render(work);
      const focusField = action === 'reschedule' ? 'event_date' : action === 'cancel-event' ? 'cancellation_message' : 'name';
      const focus = action === 'tours' ? '[data-draft-section="connections"] > summary' : `[data-field="${focusField}"]`;
      body.querySelector(focus)?.focus();
    } catch (error) {
      if (isCurrent(work)) {
        body.replaceChildren();
        say(error.message, true);
      }
    }
  }

  function registry(work, name) {
    const pending = { artists: 'new_artists', venues: 'new_venues', sources: 'new_sources' }[name];
    return [...work.directory[name], ...(pending ? work.draft[pending] : [])];
  }

  function applyVenue(work, id) {
    const venue = registry(work, 'venues').find(row => row.id === id);
    work.draft.event.venue_id = id || null;
    for (const [field, venueField] of [['timezone', 'timezone'], ['age_restriction', 'default_age_policy']]) {
      if (!work.manualDefaults.has(field) && (!work.originalId || !work.draft.event[field])) {
        work.draft.event[field] = venue?.[venueField] || null;
      }
    }
  }

  function applyOrganizationDefaults(work) {
    if (work.originalId || work.manualVenue) return;
    const venues = associatedVenues(work.directory, work.draft.event.organization_id)
      .filter(venue => venue.activity_status === 'active');
    applyVenue(work, venues.length === 1 ? venues[0].id : null);
  }

  const dataset = (section, field, row) =>
    `data-edit-part="${section}" data-field="${field}"${row == null ? '' : ` data-row="${esc(row)}"`}`;

  function render(work) {
    if (!isCurrent(work)) return;
    const { draft, directory, snapshot } = work;
    const e = draft.event;
    const pickers = new Map();
    let serial = 0;
    function input(section, key, name, value, { type = 'text', choices, row, min, max, step, placeholder } = {}) {
      const data = dataset(section, key, row);
      const prompt = esc(name);
      if (choices) return `<label>${prompt}<select ${data}>${choices.map(item => {
        const [v, name] = typeof item === 'string' ? [item, label(item)] : item;
        return `<option value="${esc(v)}" ${value === v ? 'selected' : ''}>${esc(name)}</option>`;
      }).join('')}</select></label>`;
      if (type === 'textarea') return `<label class="full-field">${prompt}<textarea rows="2" ${data}>${esc(value)}</textarea></label>`;
      if (type === 'checkbox') return `<label class="checkbox"><input type="checkbox" ${data} ${value ? 'checked' : ''}> ${prompt}</label>`;
      const shown = type === 'datetime-local' ? localDateTime(value) : value;
      return `<label>${prompt}<input type="${type}" ${data} value="${esc(shown)}"${min == null ? '' : ` min="${min}"`}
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
    function picker(name, values, attributes, selected = '', priority = [], emptyLabel = 'Choose…', creation = null) {
      const id = `draft-picker-${serial++}`;
      const first = new Set(priority.map(row => row.id));
      const options = values.map(row => ({ id: row.id, text: [row.name || row.title, row.city, row.region,
        ...(first.has(row.id) ? ['Client link'] : [])].filter(Boolean).join(' · ') }))
        .sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)) || a.text.localeCompare(b.text));
      pickers.set(id, options);
      const searchName = `Search ${name.toLowerCase().replace(/^(add |attach existing )/, '')}`;
      return `<div class="draft-picker"><label>${esc(name)}<select id="${id}" ${attributes} ${options.length ? '' : 'disabled'}>
          <option value="">${esc(options.length ? 'Choose…' : emptyLabel)}</option>${options.map(item => `<option value="${esc(item.id)}" ${item.id === selected ? 'selected' : ''}>${esc(item.text)}</option>`).join('')}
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
      return picker(name, candidates.filter(row => !used.has(row.id)), `data-add-link="${section}"`, '', priority, emptyLabel, creation);
    }
    function suggestion(section, rows) {
      if (!rows.length) return '';
      return `<div class="actions draft-actions"><span class="count">Suggested</span>${rows.map(row =>
        `<button type="button" data-draft-action="suggest" data-link-section="${section}" data-target="${esc(row.id)}">Add ${esc(row.name)}</button>`).join('')}</div>`;
    }
    function item(section, row, name, fields, remove = 'Remove from draft') {
      const key = row[rowKeys[section]];
      return `<div class="draft-item"><div class="draft-item-header"><strong>${esc(name)}</strong>
        ${remove ? `<button type="button" data-draft-action="remove" data-link-section="${section}" data-target="${esc(key)}">${remove}</button>` : ''}
        </div>${fields}</div>`;
    }
    function inlineCreate(kind, name) {
      return fold(`Add new ${name}`, `<div class="draft-inline" data-inline-create="${kind}">
        ${grid('<label>Name<input type="text" data-inline-field="name"></label>',
          kind === 'sources' ? '<label>Source URL<input type="url" data-inline-field="url"></label>' :
            '<label>City<input type="text" data-inline-field="city"></label><label>Region<input type="text" data-inline-field="region"></label>',
          kind === 'venues' ? '<label>Timezone<input type="text" data-inline-field="timezone" placeholder="America/Denver"></label><label>Default age policy<input type="text" data-inline-field="default_age_policy"></label>' : '')}
        <button type="button" data-draft-action="create-inline">Add to draft</button>
      </div>`);
    }
    const clientVenues = associatedVenues(directory, e.organization_id);
    const artists = associatedArtists(directory, e.organization_id).filter(artist => !draft.lineup.some(row => row.artist_id === artist.id));
    const displayName = (which, id) => {
      const found = registry(work, which).find(row => row.id === id);
      return found?.name || found?.title || 'Linked record';
    };
    const existing = (section, row) => snapshot?.[section]?.some(original => original[rowKeys[section]] === row[rowKeys[section]]);

    const row = (layout, ...fields) => `<div class="event-fields draft-details-row ${layout}">${fields.join('')}</div>`;
    const details = row('draft-identity',
      event('name', 'Event name'),
      event('event_type', 'Event type', { choices: choice('events', 'event_type') }),
    ) + row('draft-location',
      picker('Client organization', directory.organizations, dataset('event', 'organization_id'), e.organization_id, [], 'No organizations',
        { type: 'organizations', section: 'organization', label: 'organization' }),
      picker('Venue', registry(work, 'venues'), dataset('event', 'venue_id'), e.venue_id, clientVenues),
    ) + inlineCreate('venues', 'venue') + row('draft-schedule',
      event('event_date', 'Event date', { type: 'date' }),
      event('doors_time', 'Doors', { type: 'time' }), event('show_time', 'Show time', { type: 'time' }),
    ) + row('draft-schedule',
      event('status', 'Booking status', { choices: snapshot ? choice('events', 'status') : ['pending', ['active', 'Confirmed']] }),
      event('timezone', 'Timezone', { placeholder: 'America/Denver' }), event('age_restriction', 'Age policy'),
    )
      + fold('End date and time', grid(event('end_date', 'End date', { type: 'date' }), event('end_time', 'End time', { type: 'time' })), Boolean(e.end_date || e.end_time))
      + (snapshot && e.event_date && e.event_date !== snapshot.event.event_date
        ? '<p class="count">Saving the changed date keeps the original date in the event history.</p>' : '')
      + (snapshot && e.status === 'cancelled' ? grid(event('cancellation_message', 'Cancellation message', { type: 'textarea' })) : '')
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
    const promoters = addPicker('promoters', 'Add promoter', 'promoters')
      + draft.promoters.map(row => item('promoters', row, displayName('promoters', row.promoter_id), grid(
        enumField('promoters', row, 'role', 'Promoter role', 'event_promoters'),
        field('promoters', row, 'display_order', 'Display order', { type: 'number', min: 1, step: 1 }),
      ))).join('');
    const descriptions = grid(
      event('short_description', 'Short description', { type: 'textarea' }), event('description', 'Full description', { type: 'textarea' }),
      event('info_url', 'Event information URL', { type: 'url' }), event('facebook_event_url', 'Facebook event URL', { type: 'url' }),
      event('age_restriction_notes', 'Age policy notes', { type: 'textarea' }),
    ) + fold('Search and website details', grid(event('seo_title', 'SEO title'),
      event('seo_description', 'SEO description', { type: 'textarea' }), event('slug', 'Website slug', { placeholder: 'Generated when blank on a new event' }),
      event('display_mode', 'Display mode', { placeholder: 'full' })));
    const media = addPicker('media', 'Attach existing asset', 'assets') +
      `<label class="draft-file">Add promotional files <input type="file" data-draft-files multiple accept="${Object.keys(eventUploadExtensions).join(',')}"></label>`
      + draft.media.map(row => {
        const upload = work.newUploads.get(row.asset_id);
        const asset = directory.assets.find(entry => entry.id === row.asset_id);
        const pending = asset?.status === 'needed' && asset.storage_path?.startsWith(`control-room/event-drafts/${work.id}/`);
        const fields = grid(field('media', row, 'usage_role', 'Usage role'),
          field('media', row, 'is_primary', 'Primary for this role', { type: 'checkbox' }));
        return item('media', row, upload?.title || asset?.title || 'Attached asset', fields + (upload
          ? `<p class="count">Uploads after the event saves.</p>`
          : pending ? `<label>Resume pending upload<input type="file" data-resume-upload="${esc(row.asset_id)}"></label>` : ''));
      }).join('');

    const tours = eligibleTours(directory, draft);
    const directGenres = new Set(draft.genres.map(row => row.genre_id));
    const lineupGenres = [...lineupGenreIds(draft.lineup, work.artistGenresByArtist)]
      .filter(id => !directGenres.has(id)).map(id => displayName('genres', id)).sort((a, b) => a.localeCompare(b));
    const connections = grid(
      addPicker('tours', 'Add tour', 'tours', {
        candidates: tours, emptyLabel: tours.length ? 'All matching tours added' : 'No tours match this event',
      }),
      addPicker('genres', 'Add genre', 'genres'),
    )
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
    const setupProject = getSetupProjectRef();
    const setupTools = setupProject ? `<button type="button" data-draft-action="copy-setup">Copy setup SQL</button>
        <a href="${migrationPath}" download>Download setup SQL</a>
        <a href="https://supabase.com/dashboard/project/${esc(setupProject)}/sql/new" target="_blank" rel="noopener noreferrer">Open Supabase SQL Editor</a>` : '';
    body.innerHTML = (work.atomicSave ? '' : `<details class="draft-setup"><summary>Enable saving complete event drafts</summary>
      <p>The full event draft can be assembled here. Saving links together requires the proposed event migration in TVTT Core.</p>
      <div class="actions">${setupTools}
        <button type="button" data-draft-action="check-setup">Check setup</button></div></details>`)
      + `<p class="count">Announcement and sale times use your browser timezone (${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}).</p>`
      + Object.entries(sections).map(([key, content]) => `<details class="draft-section" data-draft-section="${key}" ${work.expanded.has(key) ? 'open' : ''}>
        <summary><strong>${sectionTitles[key]}</strong><span>${esc(summaries[key])}</span></summary><div>${content}</div></details>`).join('');
    work.pickers = pickers;
    save.disabled = false;
  }

  function addLink(work, section, id) {
    const rows = work.draft[section];
    const key = rowKeys[section];
    if (!rows || !id || rows.some(row => row[key] === id)) return;
    const defaults = {
      lineup: { role: 'performer', appearance_status: 'pending', billing_order: Math.max(0, ...work.draft.lineup.map(row => row.billing_order || 0)) + 1 },
      tickets: { ticket_type: 'general', status: 'available', is_public: false, is_primary: false },
      promoters: { role: 'promoter' }, tours: { is_primary: false }, media: { usage_role: 'general', is_primary: false },
      publications: { status: 'draft', is_featured: false }, notes: { note_type: 'general', is_pinned: false },
      research: { result: 'needs_review' },
    };
    rows.push({ [key]: id, ...defaults[section] });
    work.dirty = true;
  }

  function refreshSection(work, element) {
    const section = element.closest('[data-draft-section]')?.dataset.draftSection;
    rememberOpen(work);
    render(work);
    if (section) body.querySelector(`[data-draft-section="${section}"] > summary`)?.focus({ preventScroll: true });
  }

  body.addEventListener('input', event => {
    const work = active;
    const input = event.target;
    if (!work?.draft || work.saving || work.committed) return;
    if (input.dataset.searchPicker) {
      const element = document.getElementById(input.dataset.searchPicker);
      const current = element.value;
      const query = input.value.toLowerCase().trim();
      const options = work.pickers.get(element.id).filter(row => row.id === current || row.text.toLowerCase().includes(query));
      element.replaceChildren(new Option(options.length ? 'Choose…' : 'No matches', ''), ...options.map(row => new Option(row.text, row.id)));
      element.value = current;
      return;
    }
    const part = input.dataset.editPart;
    const key = input.dataset.field;
    if (!part || input.tagName === 'SELECT') return;
    const row = part === 'event' ? work.draft.event : part === 'settings' ? work.draft :
      work.draft[part]?.find(item => item[rowKeys[part]] === input.dataset.row);
    if (!row) return;
    let value = input.type === 'checkbox' ? input.checked : input.value || null;
    if (input.type === 'number') value = value === null ? null : Number(value);
    if (input.type === 'datetime-local' && value) {
      const parsed = new Date(value);
      value = Number.isNaN(parsed.valueOf()) ? null : parsed.toISOString();
    }
    row[key] = value;
    if (part === 'settings' && key === 'matchWebsites') work.matchTouched = true;
    if (part === 'event' && ['timezone', 'age_restriction'].includes(key)) work.manualDefaults.add(key);
    work.dirty = true;
    if (input.type === 'checkbox' && value && key === 'is_primary') {
      for (const old of work.draft[part]) {
        if (old !== row && (part !== 'media' || old.usage_role === row.usage_role)) old.is_primary = false;
      }
      refreshSection(work, input);
    }
  });

  body.addEventListener('change', event => {
    const work = active;
    const input = event.target;
    if (!work?.draft || work.saving || work.committed) return;
    if (input.hasAttribute('data-draft-files') || input.dataset.resumeUpload) {
      let error = '';
      for (const file of [...input.files]) {
        if (!eventUploadExtensions[file.type] || !file.size) { error = 'Select a JPEG, PNG, WebP, GIF, or PDF.'; continue; }
        const id = input.dataset.resumeUpload || crypto.randomUUID();
        work.files.set(id, file);
        if (!input.dataset.resumeUpload) {
          work.newUploads.set(id, { id, title: file.name.replace(/\.[^.]+$/, ''), asset_type: file.type === 'application/pdf' ? 'document' : 'flyer',
            file_name: file.name, mime_type: file.type, file_size_bytes: file.size });
          addLink(work, 'media', id);
        }
        work.dirty = true;
      }
      refreshSection(work, input);
      say(error || 'File added to draft.', Boolean(error));
      return;
    }
    if (input.tagName !== 'SELECT') return;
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
    const button = event.target.closest('[data-draft-action]');
    const work = active;
    if (!button || !work?.draft || work.saving || work.committed) return;
    const { draftAction: action, linkSection: section, target } = button.dataset;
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
    if (action === 'add' || action === 'suggest') addLink(work, section, target || crypto.randomUUID());
    else if (action === 'remove') {
      const key = rowKeys[section];
      const original = work.snapshot?.[section]?.find(row => row[key] === target);
      if (original && ['tickets', 'publications'].includes(section)) {
        const row = work.draft[section].find(row => row[key] === target);
        row.status = section === 'tickets' ? 'inactive' : 'unpublished';
        if (section === 'tickets') row.is_primary = false;
      } else work.draft[section] = work.draft[section].filter(row => row[key] !== target);
      if (section === 'media') {
        work.files.delete(target);
        work.newUploads.delete(target);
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
      work.dirty = true;
    }
    say('');
    refreshSection(work, button);
  });

  async function submit(work) {
    if (!work?.draft || work.saving || !getClient()) return;
    if (!work.committed) {
      const problem = validateEventDraft(work.draft, work.snapshot);
      if (problem) {
        body.querySelector(`[data-draft-section="${problem[0]}"]`).open = true;
        say(problem[1], true);
        return;
      }
    }
    const payload = serializeEventDraft(work.draft, work.snapshot, [...work.newUploads.values()]);
    if (!work.committed && !work.atomicSave && (hasRelatedChanges(payload) || work.files.size)) {
      const setup = body.querySelector('.draft-setup');
      if (setup) setup.open = true;
      say('This draft includes linked records. Apply the event save migration before saving the full draft.', true);
      return;
    }
    work.saving = true;
    save.disabled = true;
    closeButton.disabled = true;
    body.inert = true;
    try {
      if (!work.committed) {
        say('Saving event…');
        if (work.atomicSave) {
          const content = JSON.stringify(payload);
          if (work.attempt?.content !== content) work.attempt = { id: crypto.randomUUID(), content };
          await saveEventWorkspace(work.client, work.id, work.snapshot?.revision || null, work.attempt.id, payload);
        } else await saveBasicEvent(work.client, work.id, work.snapshot?.event, payload.event);
        if (!isCurrent(work)) return;
        work.committed = true;
        work.dirty = false;
      }
      for (const [id, file] of work.files) {
        say(`Uploading ${file.name}…`);
        await finishEventUpload(work.client, work.id, id, file);
        if (!isCurrent(work)) return;
        work.files.delete(id);
      }
      reset();
      await onSaved(work.id);
    } catch (error) {
      if (isCurrent(work)) {
        say(error.message, true);
        if (work.committed) {
          body.innerHTML = '<p>The event and its links are saved. Pending files stay private. You can retry here or reopen the event later and select the original file.</p>';
          save.textContent = 'Retry uploads';
        }
      }
    } finally {
      if (isCurrent(work)) {
        work.saving = false;
        save.disabled = false;
        closeButton.disabled = false;
      }
      body.inert = false;
    }
  }

  form.addEventListener('submit', event => { event.preventDefault(); void submit(active); });
  closeButton.addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });

  return { open, reset, hasDraft: () => Boolean(active?.dirty || active?.committed && active.files.size) };
}
