import { sceneNavigationMarkup } from './scene-navigation.mjs';
import { escapeHtml, publicUrl, validSlug } from './profile-template.mjs';

export const venueDirectoryUrl = 'https://scene.treasurevalleytechtavern.com/venues/';
export const venuePagePath = slug => `venues/${slug}/index.html`;
const clean = value => typeof value === 'string' ? value.trim() : '';
const join = (values, separator = ' · ') => values.map(clean).filter(Boolean).join(separator);
const paragraphs = value => clean(value).split(/\n\s*\n/).filter(Boolean)
  .map(part => `<p class="bio">${escapeHtml(part.trim())}</p>`).join('\n');

function venueAddress(venue) {
  const locality = join([venue.city, venue.region], ', ');
  return join([venue.address_line_1, venue.address_line_2, join([locality, venue.postal_code], ' '), venue.country], ', ');
}

function addressMarkup(address, directions) {
  return directions ? `<a href="${escapeHtml(directions)}">${escapeHtml(address)}</a>` : escapeHtml(address);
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
  return official.filter(([url]) => url);
}

function photo(venue, image, main = false) {
  const url = publicUrl(image?.url);
  if (!url) return '';
  const credit = clean(image.credit_text);
  const alt = clean(image.alt_text) || (main ? venue.name : `${venue.name} photo ${image.position}`);
  return `<figure class="venue-photo"><img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"
    ${main ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" referrerpolicy="no-referrer">
    ${credit ? `<figcaption>${escapeHtml(credit)}</figcaption>` : ''}</figure>`;
}

function visitorInformation(venue, address, directions) {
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
    return populated.length ? [`<div><dt>${label}</dt><dd>${populated.map(paragraphs).join('\n')}</dd></div>`] : [];
  });
  if (address) facts.unshift(`<div><dt>Location</dt><dd>${addressMarkup(address, directions)}</dd></div>`);
  return facts.length ? `<section class="venue-section" aria-labelledby="venue-facts-title">
    <h2 id="venue-facts-title">Know Before You Go</h2>
    <dl class="venue-facts">${facts.join('\n')}</dl>
  </section>` : '';
}

export function venueProfileContent(venue) {
  const images = venue.images ?? [];
  const primary = photo(venue, images.find(image => image.position === 1), true);
  const address = venueAddress(venue);
  const directions = clean(venue.address_line_1) && address
    ? 'https://www.google.com/maps/dir/?' + new URLSearchParams({ api: '1', destination: address }) : '';
  const type = clean(venue.venue_type);
  const locality = join([venue.city, clean(venue.region_name) || venue.region], ', ');
  const official = links(venue);
  const sections = ['venue-inside', 'venue-patio', 'venue-history'].map((id, offset) => ({
    id,
    heading: clean(venue[`page_heading_${offset + 1}`]),
    body: paragraphs(venue[`page_body_${offset + 1}`])
  }));
  const first = sections[0];
  const feature = first.heading || first.body ? photo(venue, images.find(image => image.position === 2)) : '';
  const gallery = images.filter(image => image.position > (feature ? 2 : 1)).sort((a, b) => a.position - b.position)
    .map(image => photo(venue, image)).filter(Boolean).join('\n');
  const galleryMarkup = gallery ? `<div class="venue-gallery">${gallery}</div>` : '';
  const details = sections.map(({ id, heading, body }, index) => {
    if (!heading && !body) {
      return index === 0 && gallery ? `<section class="venue-section" aria-labelledby="venue-gallery-title">
        <h2 id="venue-gallery-title">Venue photos</h2>${galleryMarkup}</section>` : '';
    }
    return `<section id="${id}" class="venue-section"${heading ? ` aria-labelledby="${id}-title"` : ''}>
      <div class="venue-feature">
        <div class="venue-copy">${heading ? `<h2 id="${id}-title">${escapeHtml(heading)}</h2>` : ''}
          ${body}
        </div>${index === 0 ? feature : ''}
      </div>${index === 0 ? galleryMarkup : ''}
    </section>`;
  });
  const secondary = details.slice(1).filter(Boolean).join('\n');
  return `<header class="venue-title">
    ${locality ? `<p>${escapeHtml(locality)}</p>` : ''}
    <h1>${escapeHtml(venue.name)}</h1>
  </header>
  <section class="venue-intro${primary ? ' venue-intro-with-image' : ''}" aria-labelledby="venue-intro-title">
    <div class="venue-copy">
      <h2 id="venue-intro-title">${escapeHtml(type || 'About the venue')}</h2>
      ${address ? `<address>${addressMarkup(address, directions)}</address>` : ''}
      ${paragraphs(clean(venue.description) || venue.short_description)}
      ${directions ? `<a class="venue-directions" href="${escapeHtml(directions)}">Get directions</a>` : ''}
      <ul class="venue-links">
        <li><a id="venue-jump-shows" href="#venue-shows" hidden>Upcoming shows</a></li>
        ${official.map(([url, label]) => `<li><a href="${escapeHtml(url)}">${escapeHtml(label)}</a></li>`).join('\n')}
      </ul>
    </div>${primary}
  </section>
  ${details[0]}
  ${secondary ? `<div class="venue-details-row">${secondary}</div>` : ''}
  ${visitorInformation(venue, address, directions)}`;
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
<link rel="icon" href="/assets/scene.favicon.png" type="image/png">
<link rel="stylesheet" href="/assets/site.css"><link rel="stylesheet" href="/assets/scene.css?v=faa54b2"><link rel="stylesheet" href="/assets/venue.css">
</head><body class="scene">
<a class="skip-link" href="#main">Skip to content</a>
<header class="scene-masthead scene-masthead--compact">
    <a class="scene-lockup" href="/" aria-label="Scene Treasure Valley home"><span class="scene-wordmark">scene<span>.</span></span>
      <span class="scene-region">Treasure<br>Valley</span></a>

  <div class="scene-masthead-notes">
    <p>For the love of local music.<br><span>Homegrown in Idaho.</span></p>
    <a class="scene-credit" href="https://treasurevalleytechtavern.com/"><span>Built by</span>Treasure Valley<br>Tech Tavern</a>
  </div>
</header>
  ${sceneNavigationMarkup('venues', 'location')}
<main id="main" class="profile venue-page" tabindex="-1" data-venue-id="${escapeHtml(venue.id)}" data-venue-slug="${escapeHtml(venue.slug)}">
<a href="/venues/" class="back-link">Back to Venue Directory</a>
<div id="venue-profile">${venueProfileContent(venue)}</div>
<section id="venue-shows" class="venue-section" aria-labelledby="venue-shows-title">
  <h2 id="venue-shows-title">What’s playing?</h2>
  <p>Upcoming shows at ${escapeHtml(venue.name)}.</p>
  <p role="status">Checking for upcoming shows…</p>
  <div id="venue-show-list"></div>
  <a id="venue-all-shows" class="venue-all-shows" href="/#happening-here" hidden>Explore all Scene shows</a>
  <noscript><p>Enable JavaScript to see upcoming shows.</p></noscript>
</section>
</main>
<footer class="site-footer"><p>Issues? <a href="mailto:issues@treasurevalleytechtavern.com">Send us an email</a></p>
  <nav aria-label="Footer navigation"><a href="https://treasurevalleytechtavern.com/contact/">Contact</a></nav>
</footer>
<script type="module" src="/assets/venue-profile.mjs"></script></body></html>
`;
}
