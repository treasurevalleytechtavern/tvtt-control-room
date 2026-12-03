import { escapeHtml, publicUrl, validSlug } from './profile-template.mjs';

export const venueDirectoryUrl = 'https://scene.treasurevalleytechtavern.com/venues/';
export const venuePagePath = slug => `venues/${slug}/index.html`;
const clean = value => typeof value === 'string' ? value.trim() : '';
const join = (values, separator = ' · ') => values.map(clean).filter(Boolean).join(separator);
const paragraphs = value => clean(value).split(/\n\s*\n/).filter(Boolean)
  .map(part => `<p class="bio">${escapeHtml(part.trim())}</p>`).join('');

function addressParts(venue) {
  const locality = join([venue.city, venue.region], ', ');
  return [venue.address_line_1, venue.address_line_2, join([locality, venue.postal_code], ' '), venue.country];
}

function links(venue) {
  const official = [['website_url', 'Official website'], ['instagram_url', 'Instagram'], ['facebook_url', 'Facebook'],
    ['tiktok_url', 'TikTok'], ['youtube_url', 'YouTube'], ['ticketing_url', 'Venue tickets']]
    .map(([field, title]) => [publicUrl(venue[field]), title]);
  const phone = clean(venue.public_phone);
  const telephone = /^[+\d][\d\s().-]*$/.test(phone) ? 'tel:' + phone.replace(/[^+\d]/g, '') : '';
  const email = clean(venue.public_email);
  if (/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email)) official.push(['mailto:' + email, 'Email']);
  if (telephone) official.push([telephone, phone]);
  const street = join(addressParts(venue), ', ');
  if (venue.address_line_1 && street) {
    official.push(['https://www.google.com/maps/search/?' + new URLSearchParams({ api: '1', query: street }), 'Directions']);
  }
  return official.filter(([url]) => url);
}

function photo(venue, image, main = false) {
  const url = publicUrl(image?.url);
  if (!url) return '';
  const credit = clean(image.credit_text);
  return `<figure class="venue-photo"><img src="${escapeHtml(url)}" alt="${escapeHtml(clean(image.alt_text) || (main ? venue.name : ''))}"
    ${main ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" referrerpolicy="no-referrer">
    ${credit ? `<figcaption>${escapeHtml(credit)}</figcaption>` : ''}</figure>`;
}

function visitorInformation(venue) {
  const flag = (value, yes, no) => value === true ? yes : value === false ? no : '';
  const facts = [
    ['Capacity', venue.capacity && String(venue.capacity), venue.capacity_notes],
    ['Ages', venue.default_age_policy],
    ['Drinks', flag(venue.has_bar, 'Bar available', 'No bar'), flag(venue.serves_liquor, 'Liquor served', 'No liquor service'), venue.drinks_notes],
    ['Seating', venue.seated_capacity && `${venue.seated_capacity} seats`, venue.seating_notes],
    ['Amenities', flag(venue.has_outdoor_space, 'Outdoor space available', 'No outdoor space'), venue.amenities_notes],
    ['Tickets', venue.ticketing_notes],
    ['Sound', venue.sound_notes],
    ['Accessibility', flag(venue.wheelchair_accessible, 'Wheelchair accessible', 'Wheelchair access unavailable'), venue.accessibility_notes],
    ['Parking', flag(venue.has_parking, 'Venue parking available', 'No venue parking'), venue.parking_notes],
    ['Food', flag(venue.serves_food, 'Food served', 'Food service unavailable'), venue.food_notes],
  ].flatMap(([label, ...values]) => {
    const populated = values.map(clean).filter(Boolean);
    return populated.length ? [`<div><dt>${label}</dt><dd>${populated.map(paragraphs).join('')}</dd></div>`] : [];
  });
  return facts.length ? `<section class="profile-section"><h2>Know Before You Go</h2><dl class="venue-facts">${facts.join('')}</dl></section>` : '';
}

export function venueProfileContent(venue) {
  const images = venue.images || [];
  const primary = photo(venue, images.find(image => image.position === 1), true);
  const gallery = images.filter(image => image.position > 1).sort((a, b) => a.position - b.position)
    .map(image => photo(venue, image)).join('');
  const address = join(addressParts(venue), ', ');
  const type = clean(venue.venue_type);
  const official = links(venue);
  const details = [1, 2, 3].map(index => {
    const heading = clean(venue[`page_heading_${index}`]);
    const body = paragraphs(venue[`page_body_${index}`]);
    if (heading) return `<section class="profile-section"><h2>${escapeHtml(heading)}</h2>${body}</section>`;
    return body ? `<div class="profile-section">${body}</div>` : '';
  }).join('');
  return `<section class="profile-section venue-intro${primary ? ' venue-intro-with-image' : ''}">
    <div><h1>${escapeHtml(venue.name)}</h1>${type ? `<p>${escapeHtml(type)}</p>` : ''}
      ${address ? `<address>${escapeHtml(address)}</address>` : ''}
      ${paragraphs(clean(venue.description) || venue.short_description)}
      ${official.length ? `<ul class="venue-links">${official.map(([url, title]) => `<li><a href="${escapeHtml(url)}">${escapeHtml(title)}</a></li>`).join('')}</ul>` : ''}
    </div>${primary}</section>
    ${details}
    ${gallery ? `<section class="profile-section"><h2>Venue photos</h2><div class="venue-gallery">${gallery}</div></section>` : ''}
    ${visitorInformation(venue)}`;
}

export function renderVenuePage(venue) {
  if (!validSlug(venue?.slug) || !venue.id || !venue.name) throw new Error('A venue ID, name and valid slug are required.');
  const canonical = venueDirectoryUrl + venue.slug + '/';
  const summary = (clean(venue.short_description) || clean(venue.description) || venue.name).replace(/\s+/g, ' ');
  const description = summary.length > 160 ? summary.slice(0, 157).trimEnd() + '…' : summary;
  const mainImage = publicUrl(venue.images?.find(image => image.position === 1)?.url);
  const title = escapeHtml(`${venue.name} | Scene Treasure Valley`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta name="description" content="${escapeHtml(description)}"><link rel="canonical" href="${canonical}">
<meta property="og:type" content="website"><meta property="og:title" content="${title}">
<meta property="og:description" content="${escapeHtml(description)}"><meta property="og:url" content="${canonical}">
${mainImage ? `<meta property="og:image" content="${escapeHtml(mainImage)}">` : ''}
<link rel="icon" href="/assets/favicon-tvtt.png"><link rel="stylesheet" href="/assets/site.css"><link rel="stylesheet" href="/assets/scene.css">
<style>
.venue-masthead {width:min(calc(100% - 2 * var(--scene-gutter,1rem)),72rem);margin-inline:auto;}
.venue-masthead .scene-lockup {display:inline-flex;align-items:center;gap:.3em;color:inherit;text-decoration:none;}
.venue-intro-with-image,.venue-gallery,.venue-facts {display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));}
.venue-intro {align-items:start;} .venue-photo {margin:0;} .venue-photo img {display:block;width:100%;height:auto;border-radius:.3rem;}
.venue-photo figcaption {font-size:.875rem;margin-top:.4rem;} .venue-links {display:flex;flex-wrap:wrap;gap:.5rem 1rem;list-style:none;padding:0;}
.venue-facts dt {font-weight:700;} .venue-facts dd {margin:.2rem 0 0;} .venue-facts p {margin:.25rem 0;}
</style></head><body class="scene">
<a class="skip-link" href="#main">Skip to content</a>
<header class="scene-masthead scene-masthead--compact venue-masthead">
  <a class="scene-lockup" href="/" aria-label="Scene Treasure Valley"><span class="scene-wordmark">scene<span>.</span></span><span class="scene-region">Treasure<br>Valley</span></a>
  <div class="scene-masthead-notes"><a class="scene-credit" href="https://treasurevalleytechtavern.com/"><span>Built by</span>Treasure Valley<br>Tech Tavern</a></div>
</header>
<main id="main" class="profile" tabindex="-1" data-venue-id="${escapeHtml(venue.id)}" data-venue-slug="${escapeHtml(venue.slug)}">
<div id="venue-profile">${venueProfileContent(venue)}</div>
<section id="venue-shows" class="profile-section"><h2>Upcoming events</h2><p role="status">Checking for upcoming events…</p>
<noscript><p>Enable JavaScript to see upcoming events from Treasure Valley Tech Tavern.</p></noscript></section>
</main>
<script type="module">
const main = document.querySelector('#main');
const profile = document.querySelector('#venue-profile');
const shows = document.querySelector('#venue-shows');
const status = shows.querySelector('[role="status"]');
for (const image of profile.querySelectorAll('.venue-photo img')) {
  const removePhoto = () => {
    const gallery = image.closest('.venue-gallery');
    image.closest('.venue-intro')?.classList.remove('venue-intro-with-image');
    image.closest('figure').remove();
    if (gallery && !gallery.children.length) gallery.closest('section').remove();
  };
  if (image.complete && !image.naturalWidth) removePhoto();
  else image.addEventListener('error', removePhoto, { once: true });
}
try {
  const [{ projectUrl, publishableKey }, { showCard }] = await Promise.all([
    import('/assets/config.mjs'), import('/assets/show-card.mjs'),
  ]);
  const query = new URLSearchParams({ target_venue: main.dataset.venueId });
  const response = await fetch(projectUrl + '/rest/v1/rpc/read_tvtt_venue_directory?' + query,
    { headers: { apikey: publishableKey, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('Upcoming events unavailable');
  const venue = await response.json();
  if (venue?.slug !== main.dataset.venueSlug) {
    const heading = document.createElement('h1');
    heading.textContent = 'Venue page unavailable';
    profile.replaceChildren(heading);
    shows.remove();
  } else if (venue.upcoming.length) {
    const list = document.createElement('ul');
    list.className = 'shows';
    list.innerHTML = venue.upcoming.map(event => showCard(event)).join('');
    status.replaceWith(list);
  } else status.textContent = 'No upcoming events currently listed.';
} catch {
  status.textContent = 'Live event listings are temporarily unavailable.';
}
</script></body></html>
`;
}
