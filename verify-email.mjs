import { connect } from './core.mjs';
import { readEmailLink } from './auth-flow.mjs';

const button = document.getElementById('verify-email-link');
const status = document.getElementById('verify-status');
let tokenHash = readEmailLink(['email_change'])?.tokenHash;
let temporaryAuth;

function say(message, error = false) {
  status.textContent = message;
  status.classList.toggle('error', error);
}

function finish(message, error = false) {
  tokenHash = null;
  button.hidden = true;
  say(message, error);
}

async function verify() {
  if (button.disabled || button.hidden) return;
  button.disabled = true;
  say('Confirming your email change…');
  try {
    temporaryAuth ??= (await connect({ temporary: true })).client.auth;
    const { data, error } = await temporaryAuth.verifyOtp({ type: 'email_change', token_hash: tokenHash });
    if (error?.status === 429) {
      say('Too many attempts. Wait a few minutes and try again.', true);
      return;
    }
    if (error?.name === 'AuthRetryableFetchError' || error?.status >= 500) throw error;
    if (error) {
      finish('This confirmation link is invalid, has expired, or has already been used. Check your email address in My Account.', true);
      return;
    }
    if (data.session) await temporaryAuth.signOut({ scope: 'local' });
    finish(data.session ? 'Your sign-in email has been updated.'
      : 'This address is confirmed. Open the confirmation email in your other inbox to finish changing your email address.');
  } catch {
    say('We couldn’t complete verification. Check your connection and try again.', true);
  } finally {
    button.disabled = false;
  }
}

if (tokenHash) {
  say('Continue if you asked to change your Control Room sign-in email.');
  button.addEventListener('click', verify);
  button.hidden = false;
} else {
  finish('Open the confirmation link from your email to approve an email-address change.', true);
}

window.addEventListener('hashchange', () => {
  if (new URLSearchParams(location.hash.slice(1)).has('token_hash')) location.reload();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
