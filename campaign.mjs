// This panel edits only the Oathbound namespace of the existing tour record.
const presets = {
  classic: ['Oathbound', '#ffffff', '#ffffff', '#ffffff', '#9098aa'],
  nocturne: ['Dark Origins', '#88ceb1', '#c7efde', '#a3e3c6', '#397e68'],
  neon: ['Myspace neon', '#30f0c0', '#ff8cde', '#30f0c0', '#c445aa'],
  ember: ['Ember', '#ff995f', '#ffd59c', '#ffb467', '#bb3f18'],
};
const colors = ['accent','accent2','button','glow'];
const uploads = { 'image/png':'png', 'image/jpeg':'jpg', 'image/webp':'webp', 'video/mp4':'mp4', 'video/webm':'webm' };
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
function local(instant) {
  const d = new Date(instant);
  if (!instant || !Number.isFinite(+d)) return '';
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0,16);
}
function instant(value) {
  const date = new Date(value);
  return value && Number.isFinite(+date) ? date.toISOString() : '';
}
function https(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  } catch { return ''; }
}
function ink(hex) {
  const [r,g,b] = hex.slice(1).match(/../g).map(v => parseInt(v,16)/255)
    .map(v => v <= .04045 ? v / 12.92 : ((v+.055)/1.055)**2.4);
  return .2126*r + .7152*g + .0722*b > .18 ? '#050505' : '#ffffff';
}
function mediaField(kind, label, types) {
  return `<div class="campaign-file"><label>${label}
   <input type="file" data-file="${kind}" accept="${types}"></label>
   <button type="button" data-upload="${kind}">Upload ${kind}</button></div>`;
}

export function mountCampaign(form, client, ownerId, duplicate, onDirty) {
  const field = key => form.elements.namedItem(key);
  const json = field('theme_settings');
  const owner = field('organization_id');
  if (!json || !ownerId) return;
  const base = JSON.parse(json.value || '{}') || {};
  if (typeof base !== 'object' || Array.isArray(base)) return;
  const saved = base.oathboundCampaign || {};
  const box = document.createElement('fieldset');
  box.className = 'record-fieldset campaign-editor';
  box.innerHTML = `<legend>Website appearance · Oathbound</legend>
    <div class="campaign-top"><label><input type="checkbox" data-key="enabled"> Enable website takeover</label>
    <span data-state role="status"></span></div>
    <div class="campaign-live"><span data-live role="status">Checking public appearance…</span>
      <button type="button" data-check>Refresh</button></div>
    <p class="count">Choose a campaign window separately from show dates. Times use ${zone}. The site changes on the next page load and reverts at the end time.</p>
    <div class="event-fields">
      <label>Starts at<input type="datetime-local" data-key="startsAt"></label>
      <label>Ends at<input type="datetime-local" data-key="endsAt"></label>
      <label>Priority (0–999)<input type="number" min="0" max="999" step="1" data-key="priority"></label>
    </div>
    <p class="count">Higher priority wins overlapping windows. The most recently updated tour wins a tie. The tour must also be Active, Approved and announced.</p>
    <div class="event-fields">
      <label>Theme preset<select data-key="theme">${Object.entries(presets).map(([key,[label]]) => `<option value="${key}">${label}</option>`).join('')}</select></label>
      <label>Above the headline<input data-key="eyebrow" placeholder="Tour name" maxlength="80"></label>
      <label>Show list heading<input data-key="showsHeading" placeholder="Tour dates" maxlength="80"></label>
    </div>
    <div class="campaign-colors event-fields">${colors.map((key,i)=>`<label>${['Accent','Subtitle','Buttons','Glow'][i]}<input type="color" data-key="${key}"></label>`).join('')}</div>
    <p class="count">Use the tour’s Logo URL, Page title, Page subtitle, Page description and SEO fields above for the homepage. Uploading replaces the corresponding URL in this form.</p>
    <div class="event-fields">
      <label>Background<select data-key="backgroundType"><option value="default">Site default</option><option value="image">Image</option><option value="video">Video</option></select></label>
      <label>Background URL<input type="url" placeholder="https://" data-key="backgroundUrl"></label>
    </div>
    <p class="count">Uploads are public immediately, even on drafts. Use promotional artwork only. PNG, JPG or WebP up to 8 MB, MP4 or WebM up to 50 MB.</p>
    <div class="campaign-uploads">
      ${mediaField('logo','Logo image','image/png,image/jpeg,image/webp')}
      ${mediaField('background','Background image or video','image/png,image/jpeg,image/webp,video/mp4,video/webm')}
    </div>
    <p class="count" data-message role="status"></p>
    <div class="campaign-preview-label">Live preview · sample show</div>
    <div class="campaign-preview">
      <img data-image alt="" hidden><video data-video muted loop playsinline hidden></video>
      <div class="campaign-content">
        <img data-logo alt="Tour logo" hidden>
        <small data-copy="eyebrow"></small><strong data-copy="title"></strong>
        <b data-copy="subtitle"></b><p data-copy="description"></p>
        <h4 data-copy="heading"></h4>
        <div class="campaign-sample"><b>SEP 14</b> Seattle, WA <span>Buy tickets</span></div>
      </div>
    </div><p class="count" data-media-error></p>`;
  form.querySelector('.actions').before(box);
  const el = key => box.querySelector('[data-key="'+key+'"]');
  const text = key => field(key)?.value.trim() || '';
  const msg = box.querySelector('[data-message]');
  const preview = box.querySelector('.campaign-preview');
  const preset = Object.hasOwn(presets,saved.theme) ? saved.theme : 'classic';
  const defaults = { theme:preset, priority:0, backgroundType:'default' };
  for (const input of box.querySelectorAll('[data-key]')) {
    const key = input.dataset.key;
    if (key === 'enabled') input.checked = !duplicate && saved.enabled === true;
    else if (input.type === 'datetime-local') input.value = local(saved[key]);
    else if (input.type === 'color') input.value = /^#[\da-f]{6}$/i.test(saved[key]) ? saved[key] : presets[preset][colors.indexOf(key)+1];
    else input.value = saved[key] ?? defaults[key] ?? '';
  }
  let changed = duplicate && Boolean(base.oathboundCampaign);
  let uploading = false;
  let checked = false;
  async function checkLive() {
    checked = true;
    const label = box.querySelector('[data-live]');
    label.textContent = 'Checking public appearance…';
    try {
      const {data, error} = await client.rpc('oathbound_campaign_v1');
      if (error) throw error;
      label.textContent = 'Live now · ' + (data?.name || 'Default Oathbound');
    } catch {
      label.textContent = 'Live status unavailable. Check the campaign SQL setup and connection.';
    }
  }
  box.querySelector('[data-check]').addEventListener('click',checkLive);
  function settings() {
    const result = {...saved};
    for (const input of box.querySelectorAll('[data-key]')) {
      const key = input.dataset.key;
      result[key] = input.type === 'checkbox' ? input.checked : input.type === 'datetime-local' ? instant(input.value)
        : input.type === 'number' ? Number(input.value) : input.value.trim();
    }
    return result;
  }
  function renderMedia(selector, url) {
    const media = box.querySelector(selector);
    if (media.dataset.url === url) return;
    media.dataset.url = url;
    media.hidden = true;
    delete media.dataset.failed;
    const updateError = () => {
      box.querySelector('[data-media-error]').textContent = box.querySelector('[data-failed]')
        ? 'Some media could not load. Check the URL and file format before publishing.' : '';
    };
    updateError();
    if (!url) { media.removeAttribute('src'); return; }
    media.onload = media.onloadeddata = () => {
      media.hidden = false;
      if (media.tagName === 'VIDEO' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        media.muted = true;
        media.play().catch(()=>{});
      }
    };
    media.onerror = () => { media.dataset.failed = 'true'; updateError(); };
    media.src = url;
  }
  function refresh() {
    const active = owner?.value === ownerId;
    box.hidden = box.disabled = !active;
    json.closest('label').hidden = active;
    if (!active) {
      field('logo_url')?.setCustomValidity('');
      return;
    }
    if (!checked) void checkLive();
    const c = settings();
    if (changed) json.value = JSON.stringify({...base, oathboundCampaign:c});
    const start = el('startsAt'), end = el('endsAt');
    start.required = end.required = c.enabled;
    end.setCustomValidity(c.enabled && c.endsAt && c.endsAt <= c.startsAt ? 'End the campaign after it starts.' : '');
    const bg = el('backgroundUrl');
    bg.required = c.enabled && c.backgroundType !== 'default';
    bg.setCustomValidity(c.backgroundUrl && !https(c.backgroundUrl) ? 'Use a public HTTPS address.' : '');
    field('logo_url')?.setCustomValidity(c.enabled && text('logo_url') && !https(text('logo_url')) ? 'Use a public HTTPS logo.' : '');
    const now = Date.now();
    const state = !c.enabled ? 'Off' : !c.startsAt || !c.endsAt || c.endsAt <= c.startsAt ? 'Set both dates'
      : text('status') !== 'active' || text('publication_status') !== 'approved' ? 'Waiting for Active and Approved'
      : now >= Date.parse(c.endsAt) ? 'Ended' : Date.parse(text('announcement_at')) >= Date.parse(c.endsAt) ? 'Announcement is after the campaign'
      : now < Date.parse(c.startsAt) || now < Date.parse(text('announcement_at')) ? 'Scheduled' : 'Eligible now';
    box.querySelector('[data-state]').textContent = state;
    preview.dataset.preset = c.theme;
    for (const key of colors) preview.style.setProperty('--camp-'+key,c[key]);
    preview.style.setProperty('--camp-ink',ink(c.button));
    const copy = {eyebrow:c.eyebrow || text('name') || 'Live dates', title:text('page_title') || text('name') || 'Upcoming shows',
      subtitle:text('page_subtitle'),description:text('page_description') || 'Find Oathbound on the road. New dates will appear here as soon as they are announced.',heading:c.showsHeading || 'Tour dates'};
    for (const [key,value] of Object.entries(copy)) box.querySelector('[data-copy="'+key+'"]').textContent = value;
    renderMedia('[data-logo]',https(text('logo_url')));
    renderMedia('[data-image]',c.backgroundType === 'image' ? https(c.backgroundUrl) : '');
    renderMedia('[data-video]',c.backgroundType === 'video' ? https(c.backgroundUrl) : '');
  }
  function handle(event) {
    if (event.target.dataset.key === 'theme') {
      colors.forEach((key,i)=>{ el(key).value = presets[el('theme').value][i+1]; });
    }
    if (event.target.dataset.key) { changed=true; onDirty(); }
    refresh();
  }
  form.addEventListener('input',handle);
  form.addEventListener('change',handle);
  form.addEventListener('submit', event => {
    if (uploading) {
      event.preventDefault();
      event.stopImmediatePropagation();
      msg.textContent = 'Wait for the upload to finish before saving.';
    }
  },true);
  for (const button of box.querySelectorAll('[data-upload]')) button.addEventListener('click',async()=>{
    const kind=button.dataset.upload;
    const file=box.querySelector('[data-file="'+kind+'"]').files[0];
    if (!file || uploading) { msg.textContent='Choose a file first.'; return; }
    const video=file.type.startsWith('video/');
    if (!uploads[file.type] || (video && kind==='logo') || file.size > (video ? 50 : 8)*1024*1024) {
      msg.textContent='Check the file type and size limits above.'; return;
    }
    uploading=true;
    msg.textContent='Uploading…';
    const path='art/'+crypto.randomUUID()+'.'+uploads[file.type];
    try {
      const bucket=client.storage.from('oathbound-campaigns');
      const {error}=await bucket.upload(path,file,{contentType:file.type,upsert:false});
      if (error) throw error;
      if (!form.isConnected || box.hidden) return;
      const url=bucket.getPublicUrl(path).data.publicUrl;
      if (kind==='logo') field('logo_url').value=url;
      else {
        el('backgroundUrl').value=url;
        el('backgroundType').value=video ? 'video' : 'image';
        changed=true;
      }
      onDirty();
      refresh();
      msg.textContent='Uploaded. Save the tour to keep this selection.';
    } catch {
      msg.textContent='Upload failed. Check the campaign SQL installation, admin access and file limits, or paste a public HTTPS URL.';
    } finally { uploading=false; }
  });
  refresh();
}
