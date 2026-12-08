export const verificationUrl = new URL('./verify-email/', import.meta.url).href;
export const passwordResetUrl = new URL('./reset-password/', import.meta.url).href;

export function readEmailLink(allowedTypes) {
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (location.hash || location.search) history.replaceState(null, '', location.pathname);
  const tokens = fragment.getAll('token_hash');
  const types = fragment.getAll('type');
  if (types.length !== 1 || !allowedTypes.includes(types[0]) || tokens.length !== 1 ||
      !/^[A-Za-z0-9_-]{32,256}$/.test(tokens[0])) return null;
  return { type: types[0], tokenHash: tokens[0] };
}
