// Artist page markup mirrors assets/profile-template.mjs in tvtt-scene.
const siteUrl = 'https://scene.treasurevalleytechtavern.com/';
const directoryPath = 'artists/';
export const directoryUrl = siteUrl + directoryPath;
export const artistPagePath = slug => `${directoryPath}${slug}/index.html`;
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
    const value = artist[field];
    const url = icon === 'spotify' ? spotifyArtistUrl(value)
      : icon === 'youtube' ? youtubePlayer(value)?.href || publicUrl(value) : publicUrl(value);
    if (!url) return [];
    const host = new URL(url).hostname;
    if (hosts && !hosts.some(domain => host === domain || host.endsWith('.' + domain))) return [];
    return [{ url, label, icon, platform: Boolean(hosts) }];
  });
}

export function artistLinkMarkup(artist) {
  const links = artistLinks(artist);
  return links.length ? `<ul class="platforms">${links.map(({url, label, icon}) =>
    `<li><a href="${escapeHtml(url)}"><svg aria-hidden="true" viewBox="0 0 24 24"><use href="/assets/icons.svg#${icon}"></use></svg><span>${label}</span></a></li>`).join('')}</ul>` : '';
}

export function designation(artist) {
  return artist.part_of_the_tavern ? `<span class="tavern-mark" title="${designationText}">
    <img src="/assets/tvtt-circle-logo.png" alt="" width="20" height="20">Part of the Tavern<span class="sr-only">. ${designationText}</span></span>` : '';
}

export function photo(artist, { eager = false } = {}) {
  const url = publicUrl(artist.profile_image_url);
  const alt = artist.profile_image_alt_text?.trim() || artist.name;
  return `<div class="artist-photo"><div class="photo-fallback">${url ? '' : '<span>Photo unavailable</span>'}</div>${url ?
    `<img class="artist-image" src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" referrerpolicy="no-referrer">` : ''}</div>`;
}

export const artistActivityLabel = artist => {
  switch (artist.activity_status) {
    case 'hiatus': return 'On hiatus';
    case 'inactive': return 'Inactive';
    case 'disbanded': return 'Disbanded';
    default: return '';
  }
};

export function artistMeta(artist, showRegion = false) {
  const classification = { local: 'Local Artist', touring: 'Touring Artist', unclassified: 'Unclassified' }[artist.classification];
  const location = [artist.city, artist.country].filter(Boolean).join(', ');
  return `<ul class="artist-meta">${[artistActivityLabel(artist), classification, location, showRegion && artist.region].filter(Boolean)
    .map(value => `<li>${escapeHtml(value)}</li>`).join('')}</ul>`;
}

export const genres = artist => artist.genres?.length ? `<ul class="genres" aria-label="Genres">${artist.genres.map(genre =>
  `<li>${escapeHtml(genre)}</li>`).join('')}</ul>` : '';

export function spotifyArtistUrl(value) {
  const url = publicUrl(value);
  if (!url) return '';
  const artist = new URL(url);
  const match = artist.pathname.match(/^\/(?:intl-[a-z-]+\/)?(?:embed\/)?artist\/([a-zA-Z0-9]+)\/?$/);
  return artist.host === 'open.spotify.com' && match ? `https://open.spotify.com/artist/${match[1]}` : '';
}

export function spotifyArtistSection(artist) {
  const url = spotifyArtistUrl(artist.spotify_url);
  if (!url) return '';
  const embedUrl = url.replace('/artist/', '/embed/artist/');
  return `<section class="profile-section spotify-section"><h2>Listen on Spotify</h2>
      <iframe class="spotify" title="${escapeHtml(artist.name)} on Spotify" src="${embedUrl}" height="352"
        allow="encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe></section>`;
}

export function youtubePlayer(value) {
  const link = publicUrl(value);
  if (!link) return null;
  const url = new URL(link);
  const path = url.pathname.replace(/\/$/, '');
  const embedHost = 'https://www.youtube-nocookie.com/embed/';
  const youtubeHost = 'https://www.youtube.com';
  const standardHosts = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'];
  const embedHosts = ['youtube-nocookie.com', 'www.youtube-nocookie.com'];
  let video;
  let playlist;
  if (url.host === 'youtu.be') {
    video = path.slice(1);
  } else if (standardHosts.includes(url.host)) {
    if (path === '/watch') video = url.searchParams.get('v');
    else if (path === '/playlist' || path === '/embed/videoseries') playlist = url.searchParams.get('list');
    else video = path.match(/^\/(?:shorts|live|embed)\/([^/]+)$/)?.[1];
  } else if (embedHosts.includes(url.host)) {
    if (path === '/embed/videoseries') playlist = url.searchParams.get('list');
    else video = path.match(/^\/embed\/([^/]+)$/)?.[1];
  }
  if (video && /^[A-Za-z0-9_-]{11}$/.test(video)) {
    return { src: embedHost + video, href: youtubeHost + '/watch?v=' + video };
  }
  if (playlist && /^[A-Za-z0-9_-]{10,128}$/.test(playlist)) {
    return { src: embedHost + 'videoseries?list=' + playlist, href: youtubeHost + '/playlist?list=' + playlist };
  }
  return null;
}

function youtubeSection(artist) {
  const player = artist.youtube_url && (youtubePlayer(artist.youtube_video_url) || youtubePlayer(artist.youtube_url));
  if (!player) return '';
  return `<section class="profile-section youtube-section"><h2>Watch on YouTube</h2>
      <iframe class="youtube" title="${escapeHtml(artist.name)} on YouTube" src="${player.src}"
        width="560" height="315" loading="lazy" allow="encrypted-media; picture-in-picture; fullscreen"
        allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
      <a href="${player.href}">Open on YouTube</a></section>`;
}

export function profileContent(artist) {
  const bio = (artist.biography || artist.short_description || '').trim();
  const image = photo(artist, { eager: true });
  const credit = publicUrl(artist.profile_image_url) && artist.profile_image_credit?.trim();
  return `<section class="profile-hero">${credit ? `<figure class="artist-credited-photo">${image}
    <figcaption class="image-credit">${escapeHtml(credit)}</figcaption></figure>` : image}
    <div class="profile-heading"><h1>${escapeHtml(artist.name)}</h1>${artistMeta(artist, true)}${genres(artist)}
    ${designation(artist)}${artist.part_of_the_tavern ? `<p class="tavern-explanation">${designationText}</p>` : ''}
    ${artistLinkMarkup(artist)}</div></section>
    ${bio ? `<section class="profile-section"><h2>About ${escapeHtml(artist.name)}</h2>${bio.split(/\n\s*\n/).map(paragraph =>
      `<p class="bio">${escapeHtml(paragraph.trim())}</p>`).join('')}</section>` : ''}
    ${spotifyArtistSection(artist) || youtubeSection(artist)}`;
}

export function artistMastheadMarkup({ directory = false } = {}) {
  const lockup = `<span class="scene-wordmark">scene<span>.</span></span>
        <span class="scene-region">Treasure<br>Valley</span>`;
  const wordmark = directory
    ? `<div class="scene-lockup" role="img" aria-label="Scene Treasure Valley">${lockup}</div>`
    : `<a class="scene-lockup" href="/artists/" aria-label="Scene Treasure Valley artist directory">${lockup}</a>`;
  return `<header class="scene-masthead${directory ? '' : ' scene-masthead--compact'}">
    <div class="scene-masthead-top">
      ${wordmark}
      <nav class="scene-menu" aria-label="Main navigation">
        <a href="/">Home</a>
        <a href="/artists/" aria-current="${directory ? 'page' : 'location'}">Artist</a>
        <a href="/venues/">Venue</a>
      </nav>
    </div>
    <div class="scene-masthead-notes">
      <p>For the love of the scene.<br><span>Homegrown in Idaho.</span></p>
      <a class="scene-credit" href="https://treasurevalleytechtavern.com/"><span>Built by</span>Treasure Valley<br>Tech Tavern</a>
    </div>
  </header>`;
}

export function artistFooterMarkup() {
  return `<footer class="site-footer"><p>Issues? <a href="mailto:issues@treasurevalleytechtavern.com">Send us an email</a></p>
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
  const title = escapeHtml(`${artist.name} | Scene Treasure Valley`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta name="description" content="${escapeHtml(excerpt)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="profile"><meta property="og:title" content="${title}">
<meta property="og:description" content="${escapeHtml(excerpt)}"><meta property="og:url" content="${canonical}">
<meta property="og:image" content="${escapeHtml(image || siteUrl + 'assets/scene-social.png')}">
<meta property="og:image:alt" content="${escapeHtml(image ? artist.profile_image_alt_text?.trim() || artist.name : 'Scene Treasure Valley')}">
<link rel="icon" href="/assets/scene.favicon.png" type="image/png"><link rel="stylesheet" href="/assets/site.css">
<link rel="stylesheet" href="/assets/scene.css">
<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script>
</head><body class="scene"><a class="skip-link" href="#main">Skip to content</a>
  ${artistMastheadMarkup()}
<main id="main" class="profile" tabindex="-1" data-artist-id="${escapeHtml(artist.id)}" data-artist-slug="${escapeHtml(artist.slug)}">
<a href="/artists/" class="back-link">Back to Artist Directory</a>
<div id="artist-profile">${profileContent(artist)}</div>
<section id="artist-shows" class="profile-section"><h2>Shows</h2>
<p>Shows listed by Treasure Valley Tech Tavern.</p><p role="status">Checking for upcoming shows…</p>
<noscript>Enable JavaScript to see show listings.</noscript></section>
</main>${artistFooterMarkup()}
<script type="module" src="/assets/profile.mjs"></script></body></html>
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
