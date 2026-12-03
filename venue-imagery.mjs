import { assetStoragePreview, eventUploadExtensions, registerPrivateAsset } from './core.mjs';
import { assetImageCandidates, httpUrl } from './domain.mjs';
import { imageUploadDetails, prepareImageUpload } from './image-upload.mjs';
import { escapeHtml as esc } from './profile-template.mjs';

const imageTypes = new Set(['photo', 'logo', 'flyer', 'social_graphic', 'release_artwork', 'qr_code']);
const uploadTypes = Object.keys(eventUploadExtensions).filter(type => type.startsWith('image/'));
const columns = 'id,title,organization_id,asset_type,alt_text,credit_text,status,storage_bucket,storage_path,mime_type,thumbnail_url,preview_url,external_url,download_url';
const isImage = asset => asset.mime_type ? asset.mime_type.startsWith('image/') : imageTypes.has(asset.asset_type);
const lastPosition = 7;
const logoPosition = lastPosition + 1;

export function mountRecordImagery(panel, { client, record, kind, loadAssets, assetOrigin, imageSettings, onUpload }) {
  const artist = kind === 'artist';
  const title = artist ? 'Artist' : 'Venue';
  const emptySlots = () => Array(lastPosition + (artist ? 2 : 1)).fill(null);
  const status = panel.querySelector('[data-image-status]');
  const content = panel.querySelector('[data-venue-image-content]');
  const picker = panel.querySelector('[data-venue-image-picker]');
  let slots = emptySlots();
  let position = null;
  let loaded = false;
  let busy = false;
  let disposed = false;
  let choices;
  let image;
  let preparing = false;
  let previewUrl;
  let pendingUpload;

  function announce(message, error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  async function run(message, operation) {
    if (busy) return;
    busy = content.inert = picker.inert = true;
    announce(message);
    try {
      await operation();
    } catch (error) {
      if (!disposed) announce(error.code === 'PGRST202' || error.code === '42703' || error.code === 'PGRST204'
        ? `Apply the ${kind === 'artist' ? 'artist imagery' : 'venue information'} migration in TVTT Core, then reload the images.` : error.message, true);
    } finally {
      busy = content.inert = picker.inert = false;
    }
  }

  function clearFile() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    image = null;
    preparing = false;
    pendingUpload = null;
  }

  function closePicker() {
    position = null;
    clearFile();
    picker.replaceChildren();
    picker.hidden = true;
  }

  function render() {
    const supporting = slots.slice(1, lastPosition + 1).flatMap((entry, offset) =>
      entry ? [{ entry, index: offset + 1 }] : []);
    function card(entry, index, previous, following) {
      const asset = entry.asset;
      const preview = entry.preview ? `<img src="${esc(entry.preview)}" alt="${esc(asset.alt_text || asset.title)}" loading="lazy" referrerpolicy="no-referrer">` : '';
      const action = (name, label, other = '') => `<button type="button" data-image-action="${name}" data-position="${index}" data-other="${other}" aria-label="${esc(label + ' ' + asset.title)}">${label}</button>`;
      return `<div class="venue-image-card">${preview}<div><strong>${esc(asset.title)}</strong>
        ${asset.credit_text ? `<p class="count">Credit ${esc(asset.credit_text)}</p>` : ''}
        <div class="actions">${action('choose', 'Replace')}${previous ? action('move', 'Move up', previous) : ''}
        ${following ? action('move', 'Move down', following) : ''}${action('remove', 'Remove')}</div></div></div>`;
    }
    function featured(index, heading, action, legacyUrl) {
      const legacy = httpUrl(legacyUrl);
      return `<h4>${heading}</h4>${slots[index] ? card(slots[index], index) : `${legacy ? `<div class="venue-image-card"><img src="${esc(legacy)}" alt="${esc(record.name)}" loading="lazy" referrerpolicy="no-referrer"><span>Existing image URL</span></div>` : ''}
        <button type="button" data-image-action="choose" data-position="${index}">${action}</button>`}`;
    }
    content.innerHTML = `${artist ? featured(logoPosition, 'Logo', 'Set logo', record.logo_url) : ''}
      ${featured(0, 'Main image', 'Set main image', record.profile_image_url)}
      <h4>Supporting images (${supporting.length}/${lastPosition})</h4>
      ${supporting.length ? `<ol class="venue-image-list">${supporting.map(({ entry, index }, i) =>
        `<li>${card(entry, index, supporting[i - 1]?.index, supporting[i + 1]?.index)}</li>`).join('')}</ol>` : ''}
      ${supporting.length < lastPosition ? `<button type="button" data-image-action="choose" data-position="${slots.indexOf(null, 1)}">Add supporting image</button>` : ''}`;
  }

  async function readImages() {
    const { data, error } = await client.from(`${kind}_assets`).select(`image_position,asset:assets(${columns})`)
      .eq(`${kind}_id`, record.id).not('image_position', 'is', null).order('image_position');
    if (error) throw error;
    const next = emptySlots();
    await Promise.all(data.map(async ({ image_position, asset }) => {
      if (!asset) return;
      const { urls } = assetImageCandidates(asset, assetOrigin?.(asset));
      const preview = urls[0] || await assetStoragePreview(client, asset);
      next[image_position - 1] = { asset, preview };
    }));
    if (disposed) return;
    slots = next;
    loaded = true;
    render();
  }

  const ids = entries => entries.map(entry => entry?.asset.id ?? null);
  async function saveImages(next) {
    const { error } = await client.rpc(`save_control_room_${kind}_images`, {
      [`target_${kind}`]: record.id, expected_images: ids(slots), selected_images: ids(next),
    });
    if (error) throw error;
    closePicker();
    try {
      await readImages();
    } catch {
      loaded = false;
      content.replaceChildren();
      announce(`${title} imagery was saved. Reload images to refresh the previews.`, true);
      return;
    }
    announce(`${title} imagery saved.`);
  }

  function selectImage(asset) {
    const next = [...slots];
    next[position] = { asset };
    return saveImages(next);
  }

  function renderChoices() {
    const search = picker.querySelector('[data-media-search]');
    const select = picker.querySelector('[data-media-choice]');
    const selected = select.value;
    const term = search.value.trim().toLowerCase();
    const used = new Set(ids(slots));
    const matching = choices.filter(asset => !used.has(asset.id) && asset.title.toLowerCase().includes(term));
    select.replaceChildren(new Option(matching.length ? 'Choose an image' : 'No matching images', ''),
      ...matching.map(asset => new Option(asset.title, asset.id)));
    if (matching.some(asset => asset.id === selected)) select.value = selected;
  }

  async function openPicker(index) {
    closePicker();
    choices ??= (await loadAssets(columns)).filter(asset => asset.status !== 'archived' && isImage(asset))
      .sort((a, b) => a.title.localeCompare(b.title));
    if (disposed) return;
    position = index;
    const target = index === 0 ? 'main image' : index === logoPosition ? 'logo' : 'supporting image';
    picker.innerHTML = `<h4>Choose ${target}</h4>
      <form data-select-existing><div class="event-fields">
        <label>Search Media<input type="search" data-media-search></label>
        <label>Image from Media<select name="asset" data-media-choice required></select></label></div>
        <button type="submit">Use selected image</button></form>
      <form data-upload-image><div class="event-fields">
        <label>Image file<input name="file" type="file" accept="${uploadTypes.join(',')}" required></label>
        <label>Title<input name="title" required></label>
        <label>Image alt text<input name="altText"></label><label>Image credit<input name="creditText"></label>
        <div class="full-field" data-upload-preview hidden>
          <label class="image-upload-option" hidden><input type="checkbox" name="preserve"> Preserve original quality</label>
          <p class="count" data-preview-details role="status"></p><img class="draft-artwork-preview" alt="Selected upload preview" hidden>
        </div></div>
        <p class="count">Uploads create private Media records. Export SVG artwork as PNG for upload.</p>
        <button type="submit">Upload and use image</button></form>
      <button type="button" data-image-action="cancel">Cancel image selection</button>`;
    picker.hidden = false;
    renderChoices();
    requestAnimationFrame(() => picker.querySelector('[data-media-search]')?.focus());
    announce('');
  }

  function showPreview(form) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    const preview = form.querySelector('[data-upload-preview]');
    const img = preview.querySelector('img');
    const preserve = form.elements.preserve;
    preserve.closest('label').hidden = !image || image.file === image.original;
    preview.hidden = !image && !preparing;
    preview.querySelector('[data-preview-details]').textContent = preparing ? 'Preparing image preview…'
      : image ? imageUploadDetails(image, preserve.checked) : '';
    img.hidden = !image;
    if (image) {
      previewUrl = URL.createObjectURL(preserve.checked ? image.original : image.file);
      img.src = previewUrl;
    } else img.removeAttribute('src');
  }

  picker.addEventListener('input', event => {
    if (event.target.matches('[data-media-search]')) renderChoices();
  });
  picker.addEventListener('change', async event => {
    const input = event.target;
    const form = input.form;
    if (input.name === 'preserve') { showPreview(form); return; }
    if (input.name !== 'file') return;
    const file = input.files[0];
    clearFile();
    form.elements.preserve.checked = false;
    preparing = Boolean(file?.size && uploadTypes.includes(file.type));
    form.querySelector('[type="submit"]').disabled = preparing;
    showPreview(form);
    if (!preparing) return;
    if (!form.elements.title.value) form.elements.title.value = file.name.replace(/\.[^.]+$/, '') || file.name;
    const prepared = await prepareImageUpload(file, imageSettings?.());
    if (disposed || !picker.contains(form) || input.files[0] !== file) return;
    image = prepared;
    preparing = form.querySelector('[type="submit"]').disabled = false;
    showPreview(form);
  });

  picker.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    if (form.matches('[data-select-existing]')) {
      const asset = choices.find(candidate => candidate.id === form.elements.asset.value);
      if (asset) void run(`Saving ${kind} imagery…`, () => selectImage(asset));
      return;
    }
    if (position === null || preparing || busy) return;
    if (!pendingUpload) {
      const original = form.elements.file.files[0];
      const title = form.elements.title.value.trim();
      if (!title || !original?.size || !uploadTypes.includes(original.type)) {
        announce('Enter a title and select a JPEG, PNG, WebP, or GIF image.', true);
        return;
      }
      const preserve = form.elements.preserve.checked;
      const file = preserve || !image ? original : image.file;
      const id = crypto.randomUUID();
      pendingUpload = { id, file, title, type: position === logoPosition ? 'logo' : 'photo',
        path: `control-room/${id}.${eventUploadExtensions[file.type]}`,
        altText: form.elements.altText.value.trim(), creditText: form.elements.creditText.value.trim(),
        dimensions: preserve ? image?.originalDimensions : image?.dimensions };
      for (const field of form.querySelectorAll('input')) field.disabled = true;
    }
    void run('Uploading and selecting image…', async () => {
      if (!pendingUpload.asset) {
        pendingUpload.asset = await registerPrivateAsset(client, record, pendingUpload);
        choices.push(pendingUpload.asset);
        choices.sort((a, b) => a.title.localeCompare(b.title));
        onUpload?.();
      }
      await selectImage(pendingUpload.asset);
    });
  });

  panel.addEventListener('click', event => {
    const button = event.target.closest('[data-image-action]');
    if (!button || busy) return;
    const action = button.dataset.imageAction;
    const index = Number(button.dataset.position);
    if (action === 'cancel') { closePicker(); announce(''); return; }
    if (action === 'reload') {
      closePicker();
      choices = null;
      void run(`Loading ${kind} images…`, async () => { await readImages(); announce(''); });
      return;
    }
    if (action === 'choose') { void run('Loading Media…', () => openPicker(index)); return; }
    const next = [...slots];
    if (action === 'remove') {
      if (index === 0 || index === logoPosition) next[index] = null;
      else { next.splice(index, 1); next.splice(lastPosition, 0, null); }
    } else {
      const other = Number(button.dataset.other);
      [next[index], next[other]] = [next[other], next[index]];
    }
    void run(`Saving ${kind} imagery…`, () => saveImages(next));
  });

  panel.addEventListener('toggle', () => {
    if (panel.open && !loaded) void run(`Loading ${kind} images…`, async () => { await readImages(); announce(''); });
  });
  return { get busy() { return busy; }, dispose() { disposed = true; clearFile(); } };
}
