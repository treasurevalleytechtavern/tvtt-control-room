import { eventUploadExtensions } from './core.mjs';
import { createEventEditor, dateTimeInZone } from './event-editor.mjs';
import { httpUrl, label } from './domain.mjs';

const chars = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => chars[ch]);
const ownerRoles = new Set(['owner', 'admin']);
const editorRoles = new Set(['owner', 'admin', 'editor']);
const duplicate = error => String(error?.statusCode) === '409' || error?.error === 'Duplicate';

async function rpc(client, name, params, signal) {
  const query = client.rpc(name, params);
  const { data, error } = await (signal ? query.abortSignal(signal) : query);
  if (error) throw new Error(error.code === 'PGRST202'
    ? 'The client workspace is waiting for the TVTT Core migration.' : error.message);
  return data;
}

async function optimizeArtwork(blob, mime) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const result = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', .85));
    if (result?.type !== 'image/webp') throw new Error('This browser could not prepare a web version of the artwork.');
    return result;
  } finally {
    bitmap.close();
  }
}

const forWork = work => ({ target_organization: work.proposal.organization, target_submission: work.id });

export function createClientWorkspace({ editorDialog, reviewDialog, clientPanel, adminPanel, memberPanel, artworkPanel,
  getClient, getOrganizations, onChange, onProfile }) {
  let view = null;
  let request;
  let review;
  const submissions = {
    async load(work) {
      const data = await rpc(work.client, 'read_control_room_submission', {
        target_organization: work.proposal.organization, target_submission: work.proposal.id || null,
        target_event: work.originalId,
      }, work.controller.signal);
      return { ...data, atomicSave: true };
    },
    save(work, draft) {
      return rpc(work.client, 'save_control_room_submission', {
        ...forWork(work), target_event: work.event_id, expected_revision: work.revision,
        base_revision: work.base_revision, request_id: work.attempt.id, draft,
      });
    },
    send(work) {
      return rpc(work.client, 'review_control_room_submission', {
        ...forWork(work), expected_revision: work.revision, action: 'submit',
      });
    },
    async upload(work, id, file) {
      const path = 'control-room/submissions/' + work.id + '/' + id + '.' + eventUploadExtensions[file.type];
      const { error } = await work.client.storage.from('private-media').upload(path, file, { upsert: false });
      if (error && !duplicate(error)) throw new Error('The draft was saved. The upload did not finish. Retry with the original file.');
      await rpc(work.client, 'finish_control_room_artwork', { target_organization: work.proposal.organization, target_asset: id });
    },
    async preview(work, asset) {
      if (asset.storage_bucket === 'public-media') {
        return work.client.storage.from('public-media').getPublicUrl(asset.storage_path).data.publicUrl;
      }
      const result = await work.client.storage.from('private-media').createSignedUrl(asset.storage_path, 120);
      return result.data?.signedUrl;
    },
    async matches(work, results) {
      const event = work.draft.event;
      if (!event.event_date || (!event.name?.trim() && !event.venue_id)) {
        results.textContent = 'Add the show date and either the name or venue to check for matches.';
        return;
      }
      results.textContent = 'Looking for matches…';
      const rows = await rpc(work.client, 'match_control_room_events', {
        target_organization: work.proposal.organization, event_name: event.name,
        show_date: event.event_date, target_venue: event.venue_id || null,
      }, work.controller.signal);
      results.innerHTML = rows.length ? '<ul>' + rows.map(row =>
        '<li>' + esc([row.name, row.venue, row.event_date].filter(Boolean).join(' · ')) +
        (row.owned && (view?.admin || editorRoles.has(view?.role)) ?
          ' <button type="button" class="record-link" data-open-match="' + esc(row.id) + '">Edit existing event</button>' : '') +
        '</li>').join('') + '</ul>' : 'No matching events were found.';
      results.onclick = event => {
        const button = event.target.closest('[data-open-match]');
        if (!button || !window.confirm('Discard the unsaved draft and open this existing event?')) return;
        editor.reset();
        openEvent(button.dataset.openMatch, work.proposal.organization);
      };
    },
  };
  const editor = createEventEditor(editorDialog, {
    getClient, getScope: () => view?.org, getSetupProjectRef: () => null, submissions, onProfile,
    onSaved: async (_id, work) => {
      await reload();
      showStatus(work.state === 'submitted' ? 'Submitted for review.' : 'Draft saved.');
    },
    onCancel: () => {},
  });

  const panel = () => view?.admin ? adminPanel : clientPanel;
  const status = () => panel()?.querySelector('[data-submission-status]');
  function showStatus(message, error = false) {
    const target = status();
    if (!target) return;
    target.textContent = message;
    target.classList.toggle('error', error);
  }

  function reset() {
    request?.abort();
    editor.reset();
    review = null;
    if (reviewDialog.open) reviewDialog.close();
    view = null;
    for (const surface of [adminPanel, clientPanel, memberPanel, artworkPanel]) {
      for (const list of surface.querySelectorAll('[data-submission-list],[data-member-list],[data-artwork-list]')) list.replaceChildren();
    }
  }

  async function load(org, role, admin = false, offset = 0) {
    request?.abort();
    request = new AbortController();
    const signal = request.signal;
    view = { org, role, admin, offset, rows: [] };
    const current = view;
    const client = getClient();
    if (!client) return;
    const currentPanel = panel();
    const list = currentPanel.querySelector('[data-submission-list]');
    const previous = currentPanel.querySelector('[data-submissions-prev]');
    const next = currentPanel.querySelector('[data-submissions-next]');
    currentPanel.hidden = !admin && role === 'viewer';
    memberPanel.hidden = artworkPanel.hidden = admin || !ownerRoles.has(role);
    if (currentPanel.hidden) return;
    list.replaceChildren();
    previous.hidden = next.hidden = true;
    showStatus('Loading submissions…');
    if (!admin && ownerRoles.has(role)) {
      void loadMembers(client, org, signal);
      void loadArtwork(client, org, signal);
    }
    try {
      current.rows = await rpc(client, 'read_control_room_submissions', { target_organization: org, page_offset: offset }, signal);
      if (signal.aborted) return;
      const canEdit = admin || editorRoles.has(role);
      const canApprove = admin || ownerRoles.has(role);
      list.innerHTML = current.rows.length ? '<ul>' + current.rows.map(row => {
        const action = (value, title) => '<button type="button" class="record-link" data-proposal-action="' + value + '">' + title + '</button>';
        const draft = row.state === 'draft';
        const submitted = row.state === 'submitted';
        const date = row.event_date || 'Date TBA';
        return '<li data-submission-id="' + esc(row.id) + '"><strong>' + esc(row.name) + '</strong><br><span class="count">' +
          esc([admin && row.organization, date, row.state === 'applied' ? 'Applied to TVTT Core' : label(row.state),
            row.live_sites > 0 ? 'Live on ' + row.live_sites + (row.live_sites === 1 ? ' website' : ' websites')
              : row.publication_status === 'approved' && 'Website approval on file',
            submitted && row.needs_owner && 'Owner approval required', row.has_directory_request && 'Directory request'].filter(Boolean).join(' · ')) + '</span>' +
          (row.missing?.length ? '<p class="count">Missing ' + esc(row.missing.join(', ')) + '</p>' : '') +
          (row.review_note ? '<p>' + esc(row.review_note) + '</p>' : '') + '<div class="actions">' +
          action('open', draft ? 'Continue draft' : 'View submission') +
          (submitted && canEdit && !row.needs_owner && !row.releasing ? action('apply', 'Apply to TVTT Core') : '') +
          (submitted && canApprove ? action('approve', row.releasing ? 'Resume approval' : 'Approve or publish') : '') +
          ((draft && (row.is_author || admin) || submitted && canEdit) && (!row.releasing || admin) ?
            action('decline', draft ? 'Discard draft' : 'Decline submission') : '') + '</div></li>';
      }).join('') + '</ul>' : '';
      previous.hidden = offset === 0;
      next.hidden = current.rows.length < 30;
      showStatus(current.rows.length ? '' : 'No submissions on this page.');
    } catch (error) {
      if (!signal.aborted) showStatus(error.message, true);
    }
  }

  const reload = () => view && load(view.org, view.role, view.admin, view.offset);
  function openEvent(eventId, organization = view?.org, section) {
    const existing = eventId && view?.rows.find(row => row.event_id === eventId && ['draft','submitted'].includes(row.state));
    if (existing) openSubmission(existing, section);
    else void editor.open(eventId, { organization, section });
  }
  function openSubmission(entry, section) {
    void editor.open(entry.event_id, { organization: entry.organization_id, id: entry.id, section });
  }

  async function publishEvent(row, organization, button) {
    const client = getClient();
    const current = view;
    if (!client || !ownerRoles.has(current?.role) || current.org !== organization) return;
    const request = {
      target_organization: organization, target_event: row.id,
    };
    button.disabled = true;
    try {
      const queue = await rpc(client, 'read_control_room_submissions', { target_organization: organization, page_offset: 0 });
      const existing = queue.find(entry => entry.event_id === row.id && ['draft','submitted'].includes(entry.state));
      if (view !== current) return;
      if (existing) {
        if (existing.state === 'submitted') await openReview(existing);
        else openSubmission(existing);
        return;
      }
      const data = await rpc(client, 'read_control_room_submission', request);
      const id = crypto.randomUUID();
      const revision = await rpc(client, 'save_control_room_submission', {
        ...request, target_submission: id, expected_revision: null, base_revision: data.base_revision,
        request_id: crypto.randomUUID(), draft: { event: {} },
      });
      await rpc(client, 'review_control_room_submission', {
        target_organization: organization, target_submission: id, expected_revision: revision, action: 'submit',
      });
      if (view === current) await openReview({ id, revision, organization_id: organization, name: row.name }, true);
    } catch (error) {
      if (view === current) showStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  async function loadMembers(client, org, signal) {
    const list = memberPanel.querySelector('[data-member-list]');
    list.textContent = 'Loading members…';
    try {
      const rows = await rpc(client, 'read_control_room_members', { target_organization: org }, signal);
        if (signal.aborted) return;
      list.innerHTML = rows.length ? '<ul>' + rows.map(row => {
        const editable = !row.self && !ownerRoles.has(row.role);
        return '<li><strong>' + esc(row.name || 'Member ' + row.user_id.slice(0, 8)) + '</strong>' +
          (editable ? '<form class="actions" data-update-member="' + esc(row.user_id) + '"><label>Role <select name="role">' +
            ['editor','contributor','viewer'].map(role => '<option value="' + role + '"' +
              (role === row.role ? ' selected' : '') + '>' + label(role) + '</option>').join('') +
            '</select></label><label>Access <select name="status">' + ['active','inactive'].map(value =>
              '<option' + (value === row.status ? ' selected' : '') + ' value="' + value + '">' + label(value) + '</option>').join('') +
            '</select></label><button type="submit">Save access</button><span role="status"></span></form>'
            : ' <span class="count">' + esc(label(row.role) + ' · ' + label(row.status)) + '</span>') + '</li>';
      }).join('') + '</ul>' : 'No organization members.';
      list.onsubmit = async event => {
        event.preventDefault();
        const form = event.target;
        const row = rows.find(entry => entry.user_id === form.dataset.updateMember);
        if (!row) return;
        const button = form.querySelector('button');
        button.disabled = true;
        const feedback = form.querySelector('[role=status]');
        try {
          await rpc(client, 'update_control_room_member', {
            target_organization: org, target_user: row.user_id, member_role: form.elements.role.value,
            member_status: form.elements.status.value, expected_updated_at: row.updated_at,
          });
          if (!signal.aborted) await loadMembers(client, org, signal);
        } catch (error) {
          feedback.textContent = error.message;
          button.disabled = false;
        }
      };
    } catch (error) {
      if (!signal.aborted) list.textContent = error.message;
    }
  }

  const addMember = memberPanel.querySelector('[data-add-client-member]');
  addMember.addEventListener('submit', async event => {
    event.preventDefault();
    const current = view;
    if (!current || !ownerRoles.has(current.role)) return;
    const user = addMember.elements.user.value.trim();
    const feedback = addMember.querySelector('[role=status]');
    const button = addMember.querySelector('button');
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(user)) {
      feedback.textContent = 'Enter the account ID provided by TVTT.';
      return;
    }
    const client = getClient();
    button.disabled = true;
    try {
      await rpc(client, 'update_control_room_member', {
        target_organization: current.org, target_user: user, member_role: addMember.elements.role.value,
        member_status: 'active', expected_updated_at: null,
      });
      if (view !== current) return;
      addMember.reset();
      feedback.textContent = 'Member added.';
      await loadMembers(client, current.org, request.signal);
    } catch (error) {
      if (view === current) feedback.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  async function loadArtwork(client, org, signal) {
    const list = artworkPanel.querySelector('[data-artwork-list]');
    list.textContent = 'Loading artwork…';
    try {
      const assets = await rpc(client, 'read_control_room_artwork_library', { target_organization: org }, signal);
      if (signal.aborted) return;
      list.replaceChildren();
      if (!assets.length) { list.textContent = 'Artwork from accepted submissions appears here for reuse.'; return; }
      const ul = document.createElement('ul');
      for (const item of assets) {
        const li = document.createElement('li');
        li.textContent = item.title + ' · ' + label(item.asset_type);
        const url = httpUrl(item.external_url) || (item.storage_path ? await submissions.preview({ client }, item) : '');
        if (signal.aborted) return;
        if (url) {
          const link = document.createElement('a');
          link.href = url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = 'Open artwork';
          li.append(' ', link);
        }
        if (item.original_path) {
          const original = document.createElement('button');
          original.type = 'button';
          original.className = 'record-link';
          original.textContent = 'Get original';
          original.onclick = async () => {
            const url = await submissions.preview({ client }, { storage_bucket: 'private-media', storage_path: item.original_path });
            if (url) {
              const download = document.createElement('a');
              download.href = url;
              download.target = '_blank';
              download.rel = 'noopener noreferrer';
              download.textContent = 'Open original';
              original.replaceWith(download);
              download.focus();
            } else original.textContent = 'Retry original';
          };
          li.append(' ', original);
        }
        ul.append(li);
      }
      list.append(ul);
    } catch (error) {
      if (!signal.aborted) list.textContent = error.message;
    }
  }

  const reviewForm = reviewDialog.querySelector('form');
  const feedback = reviewDialog.querySelector('[role=status]');
  const website = reviewForm.elements.website;
  function closeReview() {
    review = null;
    reviewDialog.close();
  }

  async function openReview(row, publishing = false) {
    const client = getClient();
    const selected = review = { row, client, publishing };
    reviewForm.reset();
    reviewForm.querySelector('button[type=submit]').disabled = true;
    reviewDialog.querySelector('h2').textContent = row.name;
    feedback.textContent = 'Loading publishing options…';
    reviewDialog.showModal();
    try {
      const data = await rpc(client, 'read_control_room_submission', {
        target_organization: row.organization_id, target_submission: row.id,
      });
      if (review !== selected) return;
      const event = { ...data.snapshot?.event, ...data.changes?.event };
      selected.zone = event.timezone || data.directory.venues.find(venue => venue.id === event.venue_id)?.timezone || 'America/Denver';
      reviewForm.querySelector('[data-publish-zone]').textContent = selected.zone;
      const sites = data.directory.websites.filter(site => site.status === 'active');
      website.replaceChildren(new Option(publishing ? 'Choose a website' : 'Keep existing website settings', ''),
        ...sites.map(site => new Option(site.name, site.id)));
      website.disabled = row.releasing;
      feedback.textContent = row.releasing ? 'Resume the approved artwork transfer and apply the event update.' : '';
      reviewForm.querySelector('button[type=submit]').disabled = false;
    } catch (error) {
      if (review === selected) feedback.textContent = error.message;
    }
  }

  function reviewArgs(row, action) {
    return { target_organization: row.organization_id, target_submission: row.id,
      expected_revision: row.revision, action };
  }

  reviewForm.addEventListener('submit', async event => {
    event.preventDefault();
    const selected = review;
    if (!selected) return;
    const submit = reviewForm.querySelector('button[type=submit]');
    const close = reviewForm.querySelector('[data-close-review]');
    const date = reviewForm.elements.date.value;
    const time = reviewForm.elements.time.value;
    const scheduled = date && time ? dateTimeInZone(date, time, selected.zone) : null;
    if (!selected.row.releasing && (date || time) && (!scheduled || !website.value)) {
      feedback.textContent = 'Choose a website and enter a valid publication date and time.';
      return;
    }
    if (selected.publishing && !selected.row.releasing && !website.value) {
      feedback.textContent = 'Choose the website where this event should appear.';
      website.focus();
      return;
    }
    submit.disabled = close.disabled = true;
    feedback.textContent = 'Recording artwork approval…';
    try {
      const args = { ...reviewArgs(selected.row, 'prepare'), target_website: website.value || null, website_publish_at: scheduled };
      const plan = await rpc(selected.client, 'review_control_room_submission', args);
      if (review !== selected) return;
      if (plan.files.length) selected.row.releasing = true;
      for (const [index, file] of plan.files.entries()) {
        feedback.textContent = 'Preparing website artwork ' + (index + 1) + ' of ' + plan.files.length + '…';
        const original = await selected.client.storage.from('private-media').download(file.private_path);
        if (original.error) throw new Error('Could not read the artwork original. Retry to resume this approval.');
        const output = await optimizeArtwork(original.data, file.mime_type);
        const { error } = await selected.client.storage.from('public-media').upload(file.public_path, output, {
          upsert: false, contentType: output.type || file.mime_type,
        });
        if (error && !duplicate(error)) throw new Error('Could not transfer approved artwork. Retry to resume this approval.');
      }
      await rpc(selected.client, 'review_control_room_submission', {
        ...args, action: 'approve', target_website: plan.website, website_publish_at: plan.publish_at,
      });
      if (review !== selected) return;
      closeReview();
      await reload();
      await onChange();
      showStatus(plan.website ? 'Approved for the selected website.' : 'Event changes approved.');
    } catch (error) {
      if (review === selected) feedback.textContent = error.message;
    } finally {
      submit.disabled = close.disabled = false;
    }
  });
  reviewForm.querySelector('[data-close-review]').addEventListener('click', closeReview);
  reviewDialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!reviewForm.querySelector('[data-close-review]').disabled) closeReview();
  });

  for (const surface of [clientPanel, adminPanel]) surface.addEventListener('click', async event => {
    if (surface !== panel() || !view) return;
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-submissions-prev')) { void load(view.org, view.role, view.admin, view.offset - 30); return; }
    if (button.hasAttribute('data-submissions-next')) { void load(view.org, view.role, view.admin, view.offset + 30); return; }
    if (button.hasAttribute('data-new-submission')) {
      const organization = view.org || surface.querySelector('[data-admin-submission-organization]')?.value;
      if (organization) openEvent(null, organization);
      else showStatus('Choose a client organization first.', true);
      return;
    }
    const row = view.rows.find(entry => entry.id === button.closest('[data-submission-id]')?.dataset.submissionId);
    if (!row) return;
    const action = button.dataset.proposalAction;
    if (action === 'open') { openSubmission(row); return; }
    if (action === 'approve') { void openReview(row); return; }
    const message = action === 'decline' ? window.prompt(row.state === 'draft' ? 'Discard this draft? Add a note if needed.' : 'Why is this submission being declined?') : null;
    if (action === 'decline' && message === null) return;
    const current = view;
    button.disabled = true;
    try {
      await rpc(getClient(), 'review_control_room_submission', { ...reviewArgs(row, action), message });
      if (view !== current) return;
      await reload();
      await onChange();
      showStatus(action === 'apply' ? 'Changes applied to TVTT Core.' : 'Submission closed.');
    } catch (error) {
      if (view === current) showStatus(error.message, true);
      button.disabled = false;
    }
  });

  function loadAdmin(organization) {
    const select = adminPanel.querySelector('[data-admin-submission-organization]');
    select.replaceChildren(new Option('Choose organization', ''), ...getOrganizations().map(org => new Option(org.name, org.id)));
    select.value = organization || '';
    return load(organization || null, 'owner', true);
  }

  return { load, loadAdmin, openEvent, publishEvent, reset, hasDraft: editor.hasDraft };
}
