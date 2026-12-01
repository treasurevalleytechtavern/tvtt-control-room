import { directoryUrl, profileContent, renderArtistPage, renderSitemap, spotifyTrack, validSlug } from './profile-template.mjs';

function download(name, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function mountArtistDirectory(panel, client, artistId) {
  const status = panel.querySelector('[role="status"]');
  const tools = panel.querySelector('[data-directory-tools]');
  let settings;
  let html = '';
  let busy = false;

  async function manage(operation = 'read', changes = {}) {
    const { data, error } = await client.rpc('manage_tvtt_artist_directory', {
      target_artist: artistId, operation, ...changes,
    });
    if (error) throw error;
    return data;
  }

  function render() {
    tools.innerHTML = `<form data-operation="inclusion" class="record-fieldset">
      <label><input type="checkbox" name="included"> Include in TVTT Artist Directory</label>
      <label>Directory URL slug <input name="slug" maxlength="100" pattern="[a-z0-9]+(-[a-z0-9]+)*" required></label>
      <p>Public URL <a data-public-url target="_blank" rel="noopener noreferrer"></a></p>
      <p>Repository file <code data-repository-file></code></p>
      <p>The slug is reserved when you save inclusion. Only Active artists with a confirmed upload appear in this directory.</p>
      <button type="submit">Save inclusion</button>
    </form>
    ${settings.client ? `<form data-operation="client" class="record-fieldset">
      <h4>Part of the Tavern</h4>
      <p data-client-name></p>
      <label><input type="checkbox" name="approved"> Approve public Part of the Tavern designation</label>
      <label>Artist client relationship start date <input type="date" name="since"></label>
      <p>Use the actual relationship start date when known. This date stays private.</p>
      <button type="submit">Save designation</button>
    </form>` : '<p>Part of the Tavern requires a direct link to an active, managed artist organization.</p>'}
    <div class="detail-actions">
      <button type="button" data-directory-action="generate">Generate artist HTML</button>
      <button type="button" data-directory-action="confirm">Confirm page is published</button>
      <button type="button" data-directory-action="sitemap">Download sitemap.xml</button>
    </div>
    <p>${settings.published ? 'Publication confirmed.' : 'Publication pending.'}
      Upload the generated page to GitHub Pages and verify the public URL before confirming. Upload a fresh sitemap after confirming or unpublishing.</p>
    <div data-directory-output hidden>
      <div class="detail-actions">
        <button type="button" data-directory-action="download">Download index.html</button>
        <button type="button" data-directory-action="copy">Copy HTML</button>
        <button type="button" data-directory-action="preview" aria-expanded="false">Toggle content preview</button>
      </div>
      <details><summary>View HTML</summary><label>Generated artist HTML<textarea readonly rows="6"></textarea></label></details>
      <div data-directory-preview class="record-fieldset" hidden></div>
    </div>
    <p>Unpublishing removes the live listing. Remove the old <code>index.html</code> from GitHub Pages and redeploy to remove the static copy.</p>`;
    const inclusion = tools.querySelector('[data-operation="inclusion"]');
    inclusion.elements.included.checked = settings.included;
    inclusion.elements.included.disabled = !settings.eligible && !settings.included;
    inclusion.elements.slug.value = validSlug(settings.slug) ? settings.slug : '';
    inclusion.elements.slug.readOnly = settings.slug_locked;
    inclusion.querySelector('button').disabled = !settings.eligible && !settings.included;
    updatePath();
    const clientForm = tools.querySelector('[data-operation="client"]');
    if (clientForm) {
      clientForm.querySelector('[data-client-name]').textContent = 'Artist organization: ' + settings.client.name;
      clientForm.elements.approved.checked = settings.client.approved;
      clientForm.elements.since.value = settings.client.since || '';
    }
    tools.querySelector('[data-directory-action="generate"]').disabled = !settings.profile;
    tools.querySelector('[data-directory-action="confirm"]').disabled = !settings.profile || settings.published;
    html = '';
  }

  function updatePath() {
    const slug = tools.querySelector('[name="slug"]').value;
    const link = tools.querySelector('[data-public-url]');
    const valid = validSlug(slug);
    link.textContent = valid ? directoryUrl + slug + '/' : 'Enter a valid slug';
    if (valid) link.href = link.textContent;
    else link.removeAttribute('href');
    tools.querySelector('[data-repository-file]').textContent = valid ? slug + '/index.html' : '—';
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    tools.inert = true;
    status.textContent = 'Working…';
    try {
      const message = await operation();
      if (panel.isConnected) status.textContent = message;
    } catch (error) {
      if (panel.isConnected) status.textContent = error.code === 'PGRST202'
        ? 'Apply the TVTT Artist Directory migration in Supabase, then reopen this artist record.'
        : error.message || 'The directory request failed.';
    } finally {
      busy = false;
      tools.inert = false;
    }
  }

  tools.addEventListener('input', event => {
    if (event.target.name === 'slug') updatePath();
  });
  tools.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    void run(async () => {
      if (form.dataset.operation === 'inclusion') {
        const include = form.elements.included.checked;
        settings = await manage(include ? 'include' : 'unpublish', { page_slug: form.elements.slug.value });
        render();
        return include ? 'Artist inclusion saved.' : 'Artist removed from the live directory. Remove their static page and upload a fresh sitemap.';
      }
      settings = await manage('client', { client_approved: form.elements.approved.checked, relationship_since: form.elements.since.value || null });
      render();
      return 'Part of the Tavern settings saved.';
    });
  });
  tools.addEventListener('click', event => {
    const button = event.target.closest('[data-directory-action]');
    if (!button) return;
    const output = tools.querySelector('[data-directory-output]');
    switch (button.dataset.directoryAction) {
      case 'generate':
        void run(async () => {
          settings = await manage();
          render();
          if (!settings.profile) throw new Error('The artist must be Active and included.');
          html = renderArtistPage(settings.profile);
          const generated = tools.querySelector('[data-directory-output]');
          generated.hidden = false;
          generated.querySelector('textarea').value = html;
          return 'HTML generated for ' + settings.slug + '/index.html.';
        });
        break;
      case 'download':
        download('index.html', html, 'text/html;charset=utf-8');
        break;
      case 'copy':
        void run(async () => {
          try {
            await navigator.clipboard.writeText(html);
            return 'HTML copied.';
          } catch {
            output.querySelector('details').open = true;
            const source = output.querySelector('textarea');
            requestAnimationFrame(() => { source.focus(); source.select(); });
            return 'Select and copy the highlighted HTML.';
          }
        });
        break;
      case 'preview': {
        const preview = output.querySelector('[data-directory-preview]');
        preview.hidden = !preview.hidden;
        if (!preview.hidden && !preview.hasChildNodes()) {
          const content = document.createElement('template');
          content.innerHTML = profileContent(settings.profile);
          content.content.querySelector('iframe')?.parentElement.remove();
          for (const icon of content.content.querySelectorAll('svg')) icon.remove();
          const brand = content.content.querySelector('.tavern-mark img');
          if (brand) brand.src = './assets/tvtt-circle-logo.png';
          const photo = content.content.querySelector('.artist-image');
          if (photo) {
            photo.width = 280;
            photo.addEventListener('error', () => {
              photo.hidden = true;
              photo.previousElementSibling.textContent = 'Photo unavailable';
            }, { once: true });
          }
          const title = content.content.querySelector('h1');
          const heading = document.createElement('h4');
          heading.textContent = title.textContent;
          title.replaceWith(heading);
          const note = document.createElement('p');
          note.textContent = 'Content preview. Site styles and live show listings appear on the published page.';
          preview.replaceChildren(note, content.content);
          const track = spotifyTrack(settings.profile.spotify_track_url);
          if (track) {
            const link = document.createElement('a');
            link.href = track;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = 'Open featured Spotify track';
            preview.append(link);
          }
        }
        button.setAttribute('aria-expanded', String(!preview.hidden));
        break;
      }
      case 'confirm':
        if (!confirm('Is the generated page available at ' + directoryUrl + settings.slug + '/?')) return;
        void run(async () => {
          settings = await manage('confirm', { page_slug: settings.slug });
          render();
          return 'Publication confirmed. Download and upload the updated sitemap.xml.';
        });
        break;
      case 'sitemap':
        void run(async () => {
          const { data, error } = await client.rpc('read_tvtt_artist_directory');
          if (error) throw error;
          download('sitemap.xml', renderSitemap(data), 'application/xml;charset=utf-8');
          return 'Sitemap generated for confirmed directory pages.';
        });
        break;
    }
  });

  await run(async () => {
    settings = await manage();
    if (panel.isConnected) render();
    return settings.eligible ? '' : 'Set the artist status to Active to generate or publish a page.';
  });
}
