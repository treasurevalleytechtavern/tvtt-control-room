import { eventSlug } from './event-draft.mjs';
import { readGenreReview } from './research-data.mjs';
import { activeResearch, artistGenreGaps, cleanResearchUrl, outcomes } from './research.mjs';

export const genreWorkflows = { artist_genres: 'Artist genre classification', genre_catalog: 'Genre catalog cleanup' };
export const genreField = workflow => workflow === 'artist_genres' ? 'genre_classification' : 'genre_metadata';
export const isGenreWorkflow = assignment => Object.hasOwn(genreWorkflows, assignment?.packet?.workflow);
export const genreGapLabel = links => {
  const gaps = artistGenreGaps(links);
  return gaps.length === 2 ? 'Primary and secondary missing'
    : gaps[0] === 'primary' ? 'Primary missing' : gaps[0] === 'secondary' ? 'Secondary missing' : 'Primary and secondary present';
};
const rootValue = 'root';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const options = (entries, value) => entries.map(([id, label]) =>
  `<option value="${escape(id)}"${value === id ? ' selected' : ''}>${escape(label)}</option>`).join('');
const complete = genre => genre?.description?.trim() && (genre.parent_genre_id || genre.is_root);

function findGenre(catalog, name) {
  if (!name) return null;
  const slug = eventSlug(name);
  const known = catalog.filter(item => item.slug === slug || eventSlug(item.name) === slug);
  return known.length === 1 ? known[0] : null;
}

export function resolveGenreProposal(catalog, matches, proposal) {
  const named = findGenre(catalog, proposal.name);
  if (named) return named;
  return catalog.find(item => item.id === matches[proposal.candidate_key]?.id) || null;
}

function parentOptions(catalog, genre) {
  const invalid = new Set(genre ? [genre.id] : []);
  // Showing only valid parents makes correction easier. The database rechecks cycles.
  let changed = true;
  while (changed) {
    const before = invalid.size;
    for (const row of catalog) if (invalid.has(row.parent_genre_id)) invalid.add(row.id);
    changed = invalid.size !== before;
  }
  return [['', 'Choose a parent'], [rootValue, 'Root genre (no parent)'],
    ...catalog.filter(row => !invalid.has(row.id)).map(row => [row.id, row.name])];
}

function sourceList(sources) {
  if (!sources.length) return '';
  return `<ul class="research-sources">${sources.map(source => `<li>
    <a href="${escape(cleanResearchUrl(source.url))}" target="_blank" rel="noopener noreferrer">${escape(source.title)}</a>
    <span class="count"> · ${escape(source.accessed_on)}</span> ${escape(source.evidence)}</li>`).join('')}</ul>`;
}

function renderCard(card, { proposal, catalog, genre, catalogOnly, sources }) {
  const metadata = catalogOnly || !complete(genre);
  const parent = (catalogOnly && findGenre(catalog, proposal.parent_name)?.id) || genre?.parent_genre_id
    || findGenre(catalog, proposal.parent_name)?.id || (genre?.is_root || proposal.root === true ? rootValue : '');
  const description = (catalogOnly && proposal.description) || genre?.description || proposal.description || '';
  const approve = !catalogOnly && !metadata;
  card.innerHTML = `
    <div class="genre-review-card-heading"><strong>${escape(proposal.name)}</strong>
      <span class="count">${catalogOnly ? 'Catalog details' : !genre ? 'New genre' : metadata ? 'Existing genre · details needed' : 'Existing genre'}</span>
    </div>
    ${proposal.evidence ? `<p>${escape(proposal.evidence)}</p>` : ''}
    ${catalogOnly ? '' : `<div class="event-fields">
      <label>Core genre <select data-match>${options([['', 'Create new genre'], ...catalog.map(row => [row.id, row.name])], genre?.id || '')}</select></label>
      <label>Role <select data-role>${options([['primary', 'Primary'], ['secondary', 'Secondary']], proposal.role)}</select></label>
    </div>`}
    ${metadata ? `<div class="event-fields">
      ${genre ? '' : `<label>New genre name <input data-name maxlength="150" value="${escape(proposal.name)}"></label>`}
      <label>Parent genre <select data-parent>${options(parentOptions(catalog, genre), parent)}</select></label>
      <label class="full-field">Genre description <textarea data-description maxlength="2000" rows="3">${escape(description)}</textarea></label>
      ${proposal.parent_name && !parent ? `<p class="count full-field">Suggested parent “${escape(proposal.parent_name)}” is unavailable. Choose an existing parent.</p>` : ''}
    </div>` : ''}
    <label class="checkbox genre-review-approve"><input type="checkbox" data-accept ${approve ? 'checked' : ''}>
      ${catalogOnly ? 'Approve description and hierarchy' : !genre ? 'Approve new genre, description and hierarchy'
        : metadata ? 'Approve this genre and its catalog details' : 'Use this genre'}</label>
    ${sources.length ? `<details><summary>Sources</summary>${sourceList(sources)}</details>` : ''}`;
  return metadata;
}

export async function mountGenreReview(root, { assignment, index, client, signal, onSave, onNavigate, onEdit }) {
  const workflow = assignment.packet.workflow;
  const catalogOnly = workflow === 'genre_catalog';
  const target = assignment.targets[index];
  const artistId = catalogOnly ? null : target.id;
  const finding = activeResearch(assignment).results.records[index].fields[genreField(workflow)];
  const navigation = `<button type="button" data-genre-nav="-1" ${index === 0 ? 'disabled' : ''}>Previous record</button>
    <button type="button" data-genre-nav="1" ${index + 1 === assignment.targets.length ? 'disabled' : ''}>Skip record</button>`;
  const navigate = event => {
    const nav = event.target.closest('[data-genre-nav]');
    if (nav) onNavigate(index + Number(nav.dataset.genreNav));
  };
  root.innerHTML = '<p role="status">Checking the Core record and current genre catalog…</p>';
  const { catalog, links, artist, saveAvailable } = await readGenreReview(client, signal, artistId);
  if (signal.aborted || !root.isConnected) return;
  const byId = new Map(catalog.map(genre => [genre.id, genre]));
  catalog.sort((left, right) => left.name.localeCompare(right.name));
  const existing = catalogOnly ? byId.get(target.id) : null;
  if (catalogOnly ? !existing : !artist) {
    root.innerHTML = `<p class="error" role="status">This ${catalogOnly ? 'genre' : 'artist'} is no longer available in Core.</p>
      <div class="actions">${navigation}</div>`;
    root.addEventListener('click', navigate, { signal });
    return;
  }
  const nextText = index + 1 < assignment.targets.length ? 'Save genres and next' : 'Save genres and finish';
  const primary = links.find(link => link.is_primary);
  const secondary = links.filter(link => !link.is_primary).map(link => byId.get(link.genre_id)?.name || 'Unknown genre');
  const proposed = finding.status === 'found' ? (catalogOnly ? [{ ...finding.value, name: target.name }] : finding.value) : [];
  root.innerHTML = `
    ${catalogOnly ? `<p class="count">Current parent · ${escape(existing.is_root ? 'Root genre' : byId.get(existing.parent_genre_id)?.name || 'Missing')}</p>`
      : `<dl class="genre-coverage">
        <div><dt>Current primary</dt><dd>${escape(primary ? byId.get(primary.genre_id)?.name || 'Unknown genre' : 'Missing')}</dd></div>
        <div><dt>Current secondary</dt><dd>${escape(secondary.join(' · ') || 'None tagged')}</dd></div>
      </dl>`}
    ${finding.notes ? `<p>${escape(finding.notes)}</p>` : ''}
    ${!proposed.length ? `<p>${escape(outcomes[finding.status])}</p>${sourceList(finding.sources)}` : ''}
    ${saveAvailable ? '' : '<p class="count">Install the genre review SQL to enable saving to Core.</p>'}
    <form data-genre-form>
      <div data-genre-cards></div>
      <p class="save-status" data-genre-error role="status"></p>
      <div class="actions">
        ${navigation}
        <button type="submit" class="primary" ${!saveAvailable || !proposed.length ? 'disabled' : ''}>${nextText}</button>
      </div>
    </form>`;
  const form = root.querySelector('form');
  const cards = proposed.map(proposal => {
    const card = document.createElement('fieldset');
    card.className = 'genre-review-card';
    const state = { card, proposal, catalog, catalogOnly, genre: existing || resolveGenreProposal(catalog, assignment.matches, proposal),
      sources: catalogOnly ? finding.sources : proposal.source_indexes.map(source => finding.sources[source]) };
    state.metadata = renderCard(card, state);
    card.addEventListener('change', event => {
      if (!event.target.matches('[data-match]')) return;
      const role = card.querySelector('[data-role]').value;
      state.proposal = { ...proposal, role };
      state.genre = byId.get(event.target.value) || null;
      state.metadata = renderCard(card, state);
      card.querySelector('[data-match]').focus();
    });
    root.querySelector('[data-genre-cards]').append(card);
    return state;
  });
  form.addEventListener('input', onEdit);
  form.addEventListener('click', navigate);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const feedback = root.querySelector('[data-genre-error]');
    try {
      const changes = [];
      const keys = new Set();
      for (const { card, metadata, genre } of cards) {
        if (!card.querySelector('[data-accept]').checked) continue;
        const name = genre?.name || card.querySelector('[data-name]').value.trim();
        const slug = eventSlug(name);
        if (!slug || keys.has(slug)) throw new Error('Choose a valid name and review each genre only once.');
        if (!genre && findGenre(catalog, name)) throw new Error(`“${name}” already exists. Choose it in the Core genre list.`);
        keys.add(slug);
        const change = { id: genre?.id || null, name, slug, role: catalogOnly ? null : card.querySelector('[data-role]').value };
        if (metadata) {
          const parent = card.querySelector('[data-parent]').value;
          const description = card.querySelector('[data-description]').value.trim();
          if (!parent || !description) throw new Error(`Approve a description and choose a parent or root for ${name}.`);
          if (genre) change.expected_updated_at = genre.updated_at;
          change.metadata = { description, parent_genre_id: parent === rootValue ? null : parent, is_root: parent === rootValue };
        }
        changes.push(change);
      }
      if (!changes.length) throw new Error('Approve at least one genre or skip this record.');
      const newPrimary = changes.filter(change => change.role === 'primary');
      const currentPrimary = links.find(link => link.is_primary);
      if (!catalogOnly && (newPrimary.length > 1 || (!newPrimary.length && !currentPrimary))) {
        throw new Error('Approve one primary genre for this artist.');
      }
      if (newPrimary.length && currentPrimary && currentPrimary.genre_id !== newPrimary[0].id
        && !confirm(`Make ${newPrimary[0].name} the primary genre? The current primary stays linked as a secondary genre.`)) return;
      feedback.textContent = '';
      onSave({ artistId, links, changes });
    } catch (error) {
      feedback.textContent = error.message;
      feedback.classList.add('error');
    }
  });
}
