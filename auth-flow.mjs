export const verificationUrl = new URL('./verify-email/', import.meta.url).href;

export function readEmailLink(allowedTypes) {
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (location.hash || location.search) history.replaceState(null, '', location.pathname);
  const tokens = fragment.getAll('token_hash');
  const types = fragment.getAll('type');
  if (types.length !== 1 || !allowedTypes.includes(types[0]) || tokens.length !== 1 ||
      !/^[A-Za-z0-9_-]{32,256}$/.test(tokens[0])) return null;
  return { type: types[0], tokenHash: tokens[0] };
}

export function passwordPolicyMessage(error) {
  if (error.code === 'same_password') return 'Choose a password different from your previous password.';
  if (error.code !== 'weak_password') return null;
  if (error.reasons?.includes('pwned')) return 'This password appears in a known breach. Choose a different password.';
  if (error.reasons?.includes('length')) return 'Choose a longer password.';
  if (error.reasons?.includes('characters')) return 'Try a password with uppercase and lowercase letters, numbers, and symbols.';
  return 'This password doesn’t meet the account requirements. Try a stronger password.';
}
