import { connect } from './core.mjs';

const flow = document.body.dataset.authFlow;
const form = document.getElementById('auth-form');
const status = document.getElementById('auth-status');
const submit = form.querySelector('button[type="submit"]');
const home = new URL('./', import.meta.url);
const resetLinkNotice = 'tvtt-control-room-reset-link-notice';

function showStatus(message, error = false) {
  status.textContent = message;
  status.classList.toggle('error', error);
}

function startRecoveryRequest() {
  const email = document.getElementById('email');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || !form.reportValidity()) return;
    const address = email.value.trim();
    submit.disabled = true;
    showStatus('Requesting a reset link…');
    try {
      const { client } = await connect({ temporary: true });
      const redirectTo = new URL('reset-password/', home).href;
      const { error } = await client.auth.resetPasswordForEmail(address, { redirectTo });
      if (error?.name === 'AuthRetryableFetchError' && error.status === 0) throw error;
      // Provider and per-address throttling errors can disclose which addresses exist.
      showStatus('If an account exists for that address, look for a reset link in your inbox or spam folder. Wait a few minutes before requesting another.');
      form.reset();
    } catch {
      showStatus('We couldn’t reach TVTT Core. Check your connection and try again.', true);
    } finally {
      submit.disabled = false;
    }
  });
  let notice;
  try {
    notice = sessionStorage.getItem(resetLinkNotice);
    sessionStorage.removeItem(resetLinkNotice);
  } catch {
    // The page can still accept a new reset request.
  }
  showStatus(notice === 'unusable' ? 'This reset link is invalid, has expired, or has already been used. You can request a new link below.' : '',
    notice === 'unusable');
  submit.disabled = false;
}

function returnToRecoveryRequest(reportUnusableLink = false) {
  if (reportUnusableLink) {
    try {
      sessionStorage.setItem(resetLinkNotice, 'unusable');
    } catch {
      // Browser storage is optional for the expired-link notice.
    }
  }
  location.replace(new URL('forgot-password/', home));
}

function readTokenHash() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (location.hash || location.search) history.replaceState(null, '', location.pathname);
  const tokens = fragment.getAll('token_hash');
  const types = fragment.getAll('type');
  return types.length === 1 && types[0] === flow && tokens.length === 1 &&
    /^[A-Za-z0-9_-]{32,256}$/.test(tokens[0]) ? tokens[0] : null;
}

function passwordError(error) {
  if (error.code === 'same_password') return 'Choose a password different from your previous password.';
  if (error.code === 'weak_password') {
    if (error.reasons?.includes('pwned')) return 'This password appears in a known breach. Choose a different password.';
    if (error.reasons?.includes('length')) return 'Choose a longer password.';
    if (error.reasons?.includes('characters')) return 'Try a password with uppercase and lowercase letters, numbers, and symbols.';
    return 'This password doesn’t meet the account requirements. Try a stronger password.';
  }
  if (['current_password_required', 'current_password_mismatch', 'insufficient_aal',
    'reauthentication_needed', 'reauthentication_not_valid'].includes(error.code)) {
    return 'TVTT Core requires additional verification to set this password. Contact Cambria for help.';
  }
  return 'We couldn’t confirm the password was saved. Try again.';
}

function startPasswordSetup() {
  let tokenHash = readTokenHash();
  const recovery = flow === 'recovery';
  const help = document.getElementById('auth-help');
  const fields = form.querySelector('fieldset');
  const password = document.getElementById('password');
  const confirmation = document.getElementById('confirm-password');
  const showPasswords = document.getElementById('show-passwords');
  const finishButton = document.getElementById('finish-auth');
  const success = recovery ? 'Your password was reset.' : 'Your invitation was accepted.';
  let auth;
  let accountId;

  function unavailable(message) {
    tokenHash = null;
    accountId = null;
    form.reset();
    form.hidden = true;
    if (recovery) {
      returnToRecoveryRequest(true);
      return;
    }
    help.hidden = false;
    showStatus(message, true);
  }

  if (!tokenHash) {
    if (recovery) returnToRecoveryRequest();
    else unavailable('Open the link in your Control Room invitation email.');
    return;
  }

  async function verifyEmailLink() {
    auth ??= (await connect({ temporary: true })).client.auth;
    const { data, error } = await auth.verifyOtp({ token_hash: tokenHash, type: flow });
    if (error?.status === 429) {
      showStatus('Too many attempts. Wait a few minutes and try again.', true);
      return false;
    }
    if (error?.name === 'AuthRetryableFetchError' || error?.status >= 500) throw error;
    if (error || !data.session?.access_token || !data.session.user?.id) {
      unavailable('This email link is invalid, has expired, or has already been used.');
      return false;
    }
    accountId = data.session.user.id;
    tokenHash = null;
    return true;
  }

  async function finish() {
    finishButton.disabled = true;
    showStatus(`${success} Signing out…`);
    try {
      const { error } = await auth.signOut({ scope: recovery ? 'global' : 'local' });
      if (error) throw error;
      if (recovery) {
        // An already issued access token may still exist in this browser after global sign-out.
        const { client } = await connect();
        const { data } = await client.auth.getSession();
        if (data.session?.user.id === accountId) await client.auth.signOut({ scope: 'local' });
      }
      try {
        sessionStorage.setItem('tvtt-control-room-account-completion', flow);
      } catch {
        // Browser storage is optional for the sign-in confirmation.
      }
      location.replace(home);
    } catch {
      showStatus(`${success} We couldn’t confirm sign-out. Try signing out again before leaving this page.`, true);
      finishButton.hidden = false;
    } finally {
      finishButton.disabled = false;
    }
  }

  function syncPasswordVisibility() {
    password.type = confirmation.type = showPasswords.checked ? 'text' : 'password';
  }

  fields.addEventListener('input', () => confirmation.setCustomValidity(''));
  showPasswords.addEventListener('change', syncPasswordVisibility);
  finishButton.addEventListener('click', finish);
  // A page restored from history should ask for the original email link again.
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (form.hidden || fields.disabled || !form.reportValidity()) return;
    if (password.value !== confirmation.value) {
      confirmation.setCustomValidity('The passwords don’t match.');
      confirmation.reportValidity();
      return;
    }

    const newPassword = password.value;
    fields.disabled = true;
    showStatus(recovery ? 'Resetting your password…' : 'Verifying your invitation and setting your password…');
    try {
      // Invitation verification stays tied to its password form submission.
      if (!accountId && (recovery || !await verifyEmailLink())) return;

      const { error } = await auth.updateUser({ password: newPassword });
      if (error) {
        if (error.status === 401 || ['session_not_found', 'session_expired', 'refresh_token_not_found'].includes(error.code)) {
          unavailable('Verification expired before the password could be saved.');
        } else {
          showStatus(passwordError(error), true);
        }
        return;
      }

      form.reset();
      syncPasswordVisibility();
      form.hidden = true;
      await finish();
    } catch {
      showStatus(accountId ? 'We couldn’t confirm the password was saved. Check your connection and try again.'
        : 'We couldn’t verify this email link. Check your connection and try again.', true);
    } finally {
      fields.disabled = false;
    }
  });
  if (recovery) {
    const verifyButton = document.getElementById('verify-reset-link');
    verifyButton.addEventListener('click', async () => {
      if (verifyButton.disabled || !tokenHash) return;
      verifyButton.disabled = true;
      showStatus('Verifying your reset link…');
      try {
        if (!await verifyEmailLink()) return;
        verifyButton.hidden = true;
        form.hidden = false;
        showStatus('Your reset link is verified. Choose a new password.');
        password.focus();
      } catch {
        showStatus('We couldn’t verify this email link. Check your connection and try again.', true);
      } finally {
        verifyButton.disabled = false;
      }
    });
    verifyButton.hidden = false;
  } else {
    form.hidden = false;
  }
}

if (flow === 'forgot') {
  startRecoveryRequest();
} else {
  // Opening a fresh email link in the same tab may only change the fragment.
  window.addEventListener('hashchange', () => {
    if (new URLSearchParams(location.hash.slice(1)).has('token_hash')) location.reload();
  });
  startPasswordSetup();
}
