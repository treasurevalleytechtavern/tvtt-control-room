import { httpUrl, label } from './domain.mjs';
import { recordTypes } from './record-fields.mjs';

const chars = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => chars[ch]);
const linkLabels = {
  website_url: 'Website', instagram_url: 'Instagram', facebook_url: 'Facebook', tiktok_url: 'TikTok',
  youtube_url: 'YouTube', spotify_url: 'Spotify', apple_music_url: 'Apple Music', bandcamp_url: 'Bandcamp',
  soundcloud_url: 'SoundCloud', link_hub_url: 'Link hub', ticketing_url: 'Ticketing',
  logo_url: 'Logo', profile_image_url: 'Profile image',
};
const longProfileFields = new Set(['short_description', 'biography', 'description', 'accessibility_notes', 'parking_notes']);
export const directoryLink = (table, id, name) =>
  '<button type="button" class="record-link" data-directory-table="' + esc(table) +
  '" data-directory-record="' + esc(id) + '">' + esc(name) + '</button>';

export function createDirectoryProfiles(dialog, { getClient, onAdminEdit, onSaved }) {
  const title = dialog.querySelector('h2');
  const body = dialog.querySelector('[data-profile-body]');
  let current;
  function reset() {
    current = null;
    if (dialog.open) dialog.close();
    body.replaceChildren();
  }

  async function open(table, id, context = {}) {
    const client = getClient();
    if (!client || !recordTypes[table]) return;
    const request = current = { table, id, context };
    title.textContent = 'Directory profile';
    body.textContent = 'Loading profile…';
    if (!dialog.open) dialog.showModal();
    const { data, error } = await client.rpc('read_control_room_directory_profile', {
      registry: table, target_record: id, context_organization: context.organization || null,
      context_event: context.event || null,
    });
    if (current !== request) return;
    if (error) {
      body.textContent = error.code === 'PGRST202' ? 'Directory profiles are waiting for the TVTT Core migration.' : error.message;
      return;
    }
    request.data = data;
    render(request);
  }

  function render(request, editing = false) {
    const { table, data, context, id } = request;
    title.textContent = data.fields.name;
    const definitions = recordTypes[table].fields.filter(field => Object.hasOwn(data.fields, field.key));
    const fieldLabel = field => linkLabels[field.key] || field.label || label(field.key);
    if (editing) {
      body.innerHTML = '<form><div class="event-fields">' + definitions.map(field => {
        const value = esc(data.fields[field.key]);
        const name = esc(field.key);
        const type = field.key.endsWith('_url') ? 'url' : field.key.endsWith('_email') ? 'email' : 'text';
        return '<label>' + esc(fieldLabel(field)) + (field.type === 'textarea'
          ? '<textarea name="' + name + '" rows="3">' + value + '</textarea>'
          : '<input name="' + name + '" type="' + type + '" value="' + value + '"' +
            (field.key === 'name' ? ' required maxlength="150"' : '') + '>') + '</label>';
      }).join('') + '</div><p role="status" class="save-status"></p><div class="actions">' +
        '<button type="button" data-cancel-profile>Cancel edit</button><button type="submit" class="primary">Save profile</button></div></form>';
      body.querySelector('[data-cancel-profile]').onclick = () => render(request);
      const form = body.querySelector('form');
      form.onsubmit = async event => {
        event.preventDefault();
        const values = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.trim() || null])
          .filter(([key, value]) => value !== data.fields[key]));
        const save = form.querySelector('button[type=submit]');
        save.disabled = true;
        const { error } = await getClient().rpc('save_control_room_directory_profile', {
          registry: table, target_record: id, expected_revision: data.revision, changes: values,
        });
        if (current !== request) return;
        if (error) { form.querySelector('[role=status]').textContent = error.message; save.disabled = false; return; }
        await open(table, id, context);
        await onSaved?.(context);
      };
      return;
    }
    const profileImage = httpUrl(data.fields.profile_image_url);
    const picture = profileImage || httpUrl(data.fields.logo_url);
    const fields = definitions.filter(field => field.key !== 'name' && data.fields[field.key]);
    const facts = fields.filter(field => !['profile_image_credit', 'profile_image_alt_text'].includes(field.key)
      && !field.key.endsWith('_url') && !longProfileFields.has(field.key));
    const descriptions = fields.filter(field => longProfileFields.has(field.key));
    const links = fields.filter(field => field.key.endsWith('_url')).flatMap(field => {
      const url = httpUrl(data.fields[field.key]);
      return url ? [`<li><a class="button-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">
        ${esc(fieldLabel(field))} <span aria-hidden="true">↗</span></a></li>`] : [];
    });
    const credit = profileImage && data.fields.profile_image_credit?.trim();
    const alt = profileImage ? data.fields.profile_image_alt_text?.trim() : '';
    body.innerHTML = (picture ? `<figure class="profile-image"><img class="draft-artwork-preview" src="${esc(picture)}" alt="${esc(alt)}" referrerpolicy="no-referrer">
      ${credit ? `<figcaption>${esc(credit)}</figcaption>` : ''}</figure>` : '')
      + (facts.length ? `<dl class="profile-facts">${facts.map(field =>
        `<div><dt>${esc(fieldLabel(field))}</dt><dd>${esc(data.fields[field.key])}</dd></div>`).join('')}</dl>` : '')
      + descriptions.map(field => `<section class="profile-description"><h3>${esc(fieldLabel(field))}</h3>
        <p>${esc(data.fields[field.key])}</p></section>`).join('')
      + (links.length ? `<section class="profile-links"><h3>Links</h3><ul>${links.join('')}</ul></section>` : '')
      + (data.can_edit ? '<div class="actions detail-actions"><button type="button" class="primary" data-edit-profile>Edit profile</button></div>' : '');
    const edit = body.querySelector('[data-edit-profile]');
    if (edit) edit.onclick = () => {
      if (context.admin) { reset(); onAdminEdit(table, id); }
      else render(request, true);
    };
  }

  dialog.querySelector('[data-close-profile]').addEventListener('click', reset);
  dialog.addEventListener('cancel', event => { event.preventDefault(); reset(); });
  return { open, reset };
}

export function createClientEventDetails(dialog, { getClient, onProfile }) {
  let request;
  const container = dialog.querySelector('[data-client-event-body]');
  function reset() {
    request?.abort();
    if (dialog.open) dialog.close();
    container.replaceChildren();
  }
  async function open(organization, id) {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    dialog.querySelector('h2').textContent = 'Event details';
    container.textContent = 'Loading event…';
    if (!dialog.open) dialog.showModal();
    const { data, error } = await getClient().rpc('read_control_room_event_links', {
      target_organization: organization, target_event: id,
    }).abortSignal(signal);
    if (signal.aborted) return;
    if (error) { container.textContent = error.message; return; }
    dialog.querySelector('h2').textContent = data.name;
    const people = (table, heading) => '<section><h3>' + heading + '</h3>' +
      (data[table].length ? '<ul>' + data[table].map(row => '<li>' + directoryLink(table, row.id, row.name) +
        (row.role ? ' · ' + esc(label(row.role)) : '') + '</li>').join('') + '</ul>' : '<p>Details TBA</p>') + '</section>';
    container.innerHTML = '<p>' + esc([data.date || 'Date TBA', label(data.status), data.timezone].filter(Boolean).join(' · ')) +
      '</p>' + (data.venue ? '<p>Venue ' + directoryLink('venues', data.venue.id, data.venue.name) + '</p>' : '<p>Venue TBA</p>') +
      people('artists', 'Lineup') + people('promoters', 'Promoters');
    container.onclick = event => {
      const entry = event.target.closest('[data-directory-record]');
      if (entry) onProfile(entry.dataset.directoryTable, entry.dataset.directoryRecord, { organization, event: id });
    };
  }
  dialog.querySelector('[data-close-client-event]').addEventListener('click', reset);
  dialog.addEventListener('cancel', event => { event.preventDefault(); reset(); });
  return { open, reset };
}
