const sections = [
  ['artists', 'Artists'],
  ['shows', 'Shows'],
  ['venues', 'Venues'],
  ['zine', 'The Zine'],
  ['community', 'Community']
];

export function sceneNavigationMarkup(active = '', current = 'page') {
  const links = sections.map(([slug, label]) => {
    const community = slug === 'community' ? ' class="scene-contribute-link"' : '';
    const selected = slug === active ? (current === 'location' ? ' aria-current="location"' : ' aria-current="page"') : '';
    return `    <a${community} href="/${slug}/"${selected}>${label}</a>`;
  });
  return `<nav class="scene-section-nav" aria-label="Main navigation">\n${links.join('\n')}\n  </nav>`;
}
