import { assetStoragePreview } from './core.mjs';
import { assetImageCandidates, assetLinkUrl, httpUrl } from './domain.mjs';

export function mediaThumbnail(asset) {
  return `<span class="media-thumbnail" data-media-thumbnail="${encodeURIComponent(asset.id)}"><span>—</span><img hidden referrerpolicy="no-referrer" alt=""></span>`;
}

export function loadMediaThumbnails(container, getAsset, client, assetOrigin) {
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      const asset = getAsset(decodeURIComponent(target.dataset.mediaThumbnail));
      if (!asset) continue;
      const { urls, storageImage } = assetImageCandidates(asset, assetOrigin(asset));
      const storageUrl = storageImage && asset.storage_path ? () => assetStoragePreview(client, asset) : null;
      showImage(target, asset, urls, storageUrl);
    }
  });
  for (const preview of container.querySelectorAll('[data-media-thumbnail]')) observer.observe(preview);
  return () => observer.disconnect();
}

function showImage(preview, asset, urls, storageUrl) {
  const candidates = storageUrl ? [...urls, storageUrl] : [...urls];
  const image = preview.querySelector('img');
  const placeholder = preview.querySelector('span');
  image.alt = asset.alt_text || asset.title || 'Asset preview';
  async function next() {
    while (candidates.length) {
      const candidate = candidates.shift();
      const url = typeof candidate === 'function' ? await candidate().catch(() => '') : candidate;
      if (!preview.isConnected) return;
      if (url) {
        image.src = url;
        return;
      }
    }
    if (preview.isConnected) {
      image.hidden = true;
      if (placeholder) placeholder.textContent = placeholder.dataset.unavailable || '—';
    }
  }
  image.onerror = next;
  image.onload = () => {
    image.hidden = false;
    if (placeholder) placeholder.hidden = true;
  };
  void next();
}

export function assetPreviewPanel() {
  return `<div class="media-file" data-media-file>
    <div data-media-preview hidden><span data-unavailable="Image preview unavailable.">Loading image preview…</span>
      <img class="media-record-image" hidden referrerpolicy="no-referrer" alt=""></div>
    <div data-media-url hidden>
      <label><span data-media-url-label>File URL</span><input type="url" readonly></label>
      <div class="actions">
        <a target="_blank" rel="noopener noreferrer" hidden>Open file</a>
        <button type="button" data-copy-media-url disabled>Copy URL</button>
        <button type="button" data-refresh-media-url hidden>Refresh URL</button>
      </div>
      <p class="count" data-media-url-note></p>
      <p class="count" role="status"></p>
    </div>
  </div>`;
}

export function mountAssetPreview(panel, client, asset, origin) {
  const privateFile = asset.storage_bucket === 'private-media';
  const externalUrl = privateFile ? '' : [asset.external_url, asset.preview_url, asset.download_url, asset.thumbnail_url]
    .map(value => assetLinkUrl(value, origin)).find(Boolean);
  const storedFile = Boolean(asset.storage_path && ['private-media', 'public-media'].includes(asset.storage_bucket));
  let storedUrl;
  const storageUrl = () => storedUrl ??= assetStoragePreview(client, asset).then(httpUrl).catch(() => '');
  const preview = panel.querySelector('[data-media-preview]');
  const { urls, storageImage } = assetImageCandidates(asset, origin);
  if (urls.length || (storageImage && storedFile)) {
    preview.hidden = false;
    showImage(preview, asset, urls, storageImage && storedFile ? storageUrl : null);
  }
  if (!storedFile && !externalUrl) return;

  const links = panel.querySelector('[data-media-url]');
  const input = links.querySelector('input');
  const open = links.querySelector('a');
  const copy = links.querySelector('[data-copy-media-url]');
  const refresh = links.querySelector('[data-refresh-media-url]');
  const status = links.querySelector('[role="status"]');
  links.hidden = false;
  if (asset.storage_bucket === 'public-media') links.querySelector('[data-media-url-label]').textContent = 'Public URL';
  refresh.hidden = !privateFile;
  if (privateFile) links.querySelector('[data-media-url-note]').textContent =
    'Private file links expire after five minutes. Use Refresh URL for a fresh link.';

  async function populate() {
    refresh.disabled = true;
    copy.disabled = true;
    status.textContent = 'Getting file URL…';
    const url = (storedFile ? await storageUrl() : '') || externalUrl || '';
    if (!panel.isConnected) return;
    input.value = url;
    open.hidden = !url;
    if (url) open.href = url;
    else open.removeAttribute('href');
    copy.disabled = !url;
    refresh.disabled = false;
    status.textContent = url ? '' : 'The file URL is unavailable.';
  }

  refresh.addEventListener('click', async () => {
    storedUrl = undefined;
    await populate();
    if (input.value && !preview.hidden && preview.querySelector('img').hidden) {
      showImage(preview, asset, [], storageUrl);
    }
  });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(input.value);
      status.textContent = 'URL copied.';
    } catch {
      input.focus();
      input.select();
      status.textContent = 'Press Ctrl+C to copy the selected URL.';
    }
  });
  void populate();
}
