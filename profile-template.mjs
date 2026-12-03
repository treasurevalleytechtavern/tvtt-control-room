export const directoryUrl = 'https://artist.treasurevalleytechtavern.com/';
const tvtt = 'Treasure Valley Tech Tavern';
const designationText = 'These artists work directly with Treasure Valley Tech Tavern for digital support.';
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => entities[char]);
export const validSlug = value => typeof value === 'string' && value.length <= 100 &&
  /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && !['assets', 'scripts', 'tests', 'docs'].includes(value);

export function publicUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return '';
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || /\/storage\/v1\/object\/(sign|authenticated)\//i.test(url.pathname) ||
        [...url.searchParams.keys()].some(key => /^(access_token|api_key|apikey|x-amz-signature|x-goog-signature|token)$/i.test(key))) return '';
    return url.href;
  } catch {
    return '';
  }
}

const platforms = [
  ['website_url', 'Website', 'web'],
  ['instagram_url', 'Instagram', 'instagram', ['instagram.com']],
  ['facebook_url', 'Facebook', 'facebook', ['facebook.com', 'fb.com']],
  ['tiktok_url', 'TikTok', 'tiktok', ['tiktok.com']],
  ['youtube_url', 'YouTube', 'youtube', ['youtube.com', 'youtu.be']],
  ['spotify_url', 'Spotify', 'spotify', ['open.spotify.com']],
  ['bandcamp_url', 'Bandcamp', 'bandcamp', ['bandcamp.com']],
  ['apple_music_url', 'Apple Music', 'apple', ['music.apple.com', 'itunes.apple.com']],
  ['soundcloud_url', 'SoundCloud', 'soundcloud', ['soundcloud.com']],
  ['link_hub_url', 'More links', 'link'],
];

function artistLinks(artist) {
  return platforms.flatMap(([field, label, icon, hosts]) => {
    const url = publicUrl(artist[field]);
    if (!url) return [];
    const host = new URL(url).hostname;
    if (hosts && !hosts.some(domain => host === domain || host.endsWith('.' + domain))) return [];
    if (icon === 'spotify' && !/^\/(?:intl-[a-z-]+\/)?artist\/[a-zA-Z0-9]+\/?$/.test(new URL(url).pathname)) return [];
    return [{ url, label, icon, platform: Boolean(hosts) }];
  });
}

export function artistLinkMarkup(artist) {
  const links = artistLinks(artist);
  return links.length ? `<ul class="platforms">${links.map(({url, label, icon}) =>
    `<li><a href="${escapeHtml(url)}"><svg aria-hidden="true" viewBox="0 0 24 24"><use href="./assets/icons.svg#${icon}"></use></svg><span>${label}</span></a></li>`).join('')}</ul>` : '';
}

export function designation(artist) {
  return artist.part_of_the_tavern ? `<span class="tavern-mark" title="${designationText}">
    <img src="./assets/tvtt-circle-logo.png" alt="" width="20" height="20">Part of the Tavern<span class="sr-only">. ${designationText}</span></span>` : '';
}

export function photo(artist, { eager = false } = {}) {
  const url = publicUrl(artist.profile_image_url);
  return `<div class="artist-photo"><div class="photo-fallback">${url ? '' : '<span>Photo unavailable</span>'}</div>${url ?
    `<img class="artist-image" src="${escapeHtml(url)}" alt="${escapeHtml(artist.name)}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" referrerpolicy="no-referrer">` : ''}</div>`;
}

export function artistMeta(artist, showRegion = false) {
  const classification = { local: 'Local Artist', touring: 'Touring Artist', unclassified: 'Unclassified' }[artist.classification];
  const location = [artist.city, artist.country].filter(Boolean).join(', ');
  return `<ul class="artist-meta">${[classification, location, showRegion && artist.region].filter(Boolean)
    .map(value => `<li>${escapeHtml(value)}</li>`).join('')}</ul>`;
}

export const genres = artist => artist.genres?.length ? `<ul class="genres" aria-label="Genres">${artist.genres.map(genre =>
  `<li>${escapeHtml(genre)}</li>`).join('')}</ul>` : '';

export function spotifyTrack(value) {
  const url = publicUrl(value);
  if (!url) return '';
  const track = new URL(url);
  const match = track.pathname.match(/^\/(?:intl-[a-z-]+\/)?(?:embed\/)?track\/([a-zA-Z0-9]+)\/?$/);
  return track.hostname === 'open.spotify.com' && match ? `https://open.spotify.com/embed/track/${match[1]}` : '';
}

export function profileContent(artist) {
  const track = spotifyTrack(artist.spotify_track_url);
  const bio = (artist.biography || artist.short_description || '').trim();
  return `<section class="profile-hero">${photo(artist, { eager: true })}
    <div class="profile-heading"><h1>${escapeHtml(artist.name)}</h1>${artistMeta(artist, true)}${genres(artist)}
    ${designation(artist)}${artist.part_of_the_tavern ? `<p class="tavern-explanation">${designationText}</p>` : ''}
    ${artistLinkMarkup(artist)}</div></section>
    ${bio ? `<section class="profile-section"><h2>About ${escapeHtml(artist.name)}</h2>${bio.split(/\n\s*\n/).map(paragraph =>
      `<p class="bio">${escapeHtml(paragraph.trim())}</p>`).join('')}</section>` : ''}
    ${track ? `<section class="profile-section"><h2>Featured track</h2>
      <iframe class="spotify" title="Featured Spotify track by ${escapeHtml(artist.name)}" src="${track}" height="152"
        allow="encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe></section>` : ''}`;
}

function siteHeader(slug) {
  return `<a class="skip-link" href="./${slug}/#main">Skip to content</a>
  <header class="site-header"><div class="site-header-inner">
    <a href="https://treasurevalleytechtavern.com/" class="site-logo"><img src="./assets/tvtt-circle-logo.png" alt="${tvtt}" width="60" height="60"></a>
    <nav aria-label="Main navigation"><a href="./">Artist Directory</a><a href="https://treasurevalleytechtavern.com/">Home</a></nav>
  </div></header>`;
}

function siteFooter() {
  return `<footer class="site-footer"><div><p>Powered by ${tvtt}</p>
    <p>Issues? <a href="mailto:issues@treasurevalleytechtavern.com">Send us an email</a></p></div>
    <nav aria-label="Footer navigation"><a href="https://treasurevalleytechtavern.com/contact/">Contact</a></nav></footer>`;
}

export function renderArtistPage(artist) {
  if (!validSlug(artist?.slug) || !artist.id || !artist.name) throw new Error('An artist ID, name and valid directory slug are required.');
  const canonical = directoryUrl + artist.slug + '/';
  const description = (artist.short_description || artist.biography || [artist.name, artist.city].filter(Boolean).join(' · '))
    .trim().replace(/\s+/g, ' ');
  const excerpt = description.length > 160 ? description.slice(0, 157).trimEnd() + '…' : description;
  const image = publicUrl(artist.profile_image_url);
  const links = artistLinks(artist);
  const schema = {
    '@context': 'https://schema.org',
    '@type': artist.artist_type === 'solo_artist' ? 'Person' : artist.artist_type === 'band' || artist.artist_type === 'collective' ? 'MusicGroup' : 'Thing',
    name: artist.name, url: canonical, description: excerpt,
    ...(image && { image }),
    ...(links.some(link => link.platform) && { sameAs: links.filter(link => link.platform).map(link => link.url) }),
    ...(artist.genres?.length && ['band', 'collective'].includes(artist.artist_type) && { genre: artist.genres }),
  };
  const title = escapeHtml(`${artist.name} | ${tvtt} Artist Directory`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<base href="../">
<title>${title}</title><meta name="description" content="${escapeHtml(excerpt)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="profile"><meta property="og:title" content="${title}">
<meta property="og:description" content="${escapeHtml(excerpt)}"><meta property="og:url" content="${canonical}">
<meta property="og:image" content="${escapeHtml(image || directoryUrl + 'assets/tvtt-circle-logo.png')}">
<meta property="og:image:alt" content="${escapeHtml(image ? artist.name : tvtt)}">
<link rel="icon" href="./assets/favicon-tvtt.png"><link rel="stylesheet" href="./assets/site.css">
<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script>
</head><body>${siteHeader(artist.slug)}
<main id="main" class="profile" data-artist-id="${escapeHtml(artist.id)}" data-artist-slug="${escapeHtml(artist.slug)}">
<a href="./" class="back-link">Back to Artist Directory</a>
<div id="artist-profile">${profileContent(artist)}</div>
<section id="artist-shows" class="profile-section"><h2>Upcoming shows</h2>
<p>Shows listed by Treasure Valley Tech Tavern.</p><p role="status">Checking for upcoming shows…</p>
<noscript>Enable JavaScript to see show listings.</noscript></section>
</main>${siteFooter()}
<script type="module" src="./assets/profile.mjs"></script></body></html>
`;
}

export function renderSitemap(records, baseUrl = directoryUrl, includeIndex = true) {
  const paths = records.map(record => record.slug).filter(validSlug).sort().map(slug => slug + '/');
  if (includeIndex) paths.unshift('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map(path => `  <url><loc>${baseUrl}${path}</loc></url>`).join('\n')}
</urlset>
`;
}
