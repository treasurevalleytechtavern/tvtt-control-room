// Shared by TVTT artist lists. Keep this module independent of any individual site.
const artistOrder = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });

export function artistSortKey(name) {
  return String(name ?? '').normalize('NFKC')
    .replace(/^[\s\p{P}\p{S}]+/u, '')
    // Require a space after the article and any decoration, so A-ha and A$AP keep their first letter.
    .replace(/^(?:an|the|a)[\p{P}\p{S}]*\s+/iu, '')
    .replace(/[\p{P}\p{S}]/gu, '')
    .trim().replace(/\s+/gu, ' ');
}

export function compareArtistNames(left, right) {
  const a = artistSortKey(left);
  const b = artistSortKey(right);
  return Number(!a) - Number(!b) || artistOrder.compare(a, b);
}
