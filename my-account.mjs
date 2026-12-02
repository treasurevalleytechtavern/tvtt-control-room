import { label } from './domain.mjs';
import { passwordPolicyMessage, verificationUrl } from './auth-flow.mjs';

export function createMyAccount(dialog, onUser, onClose) {
  const select = id => dialog.querySelector(`#my-account-${id}`);
  const profileForm = select('profile');
  const name = select('name');
  const nameButton = profileForm.querySelector('button');
  const nameStatus = select('name-status');
  const emailStatus = select('email-status');
  const passwordStatus = select('password-status');
  const memberships = select('memberships');
  const membershipStatus = select('memberships-status');
  const emailForm = select('change-email');
  const passwordForm = select('change-password');
  const currentPassword = select('current-password');
  const password = select('new-password');
  const confirmation = select('confirm-password');
  const code = select('code');
  let active;

  const isOpen = work => work && active === work && dialog.open;
  function say(element, message, error = false) {
    element.textContent = message;
    element.classList.toggle('error', error);
  }

  function syncUser(user) {
    if (!isOpen(active) || active.user.id !== user?.id) return;
    active.user = user;
    select('email').textContent = user.email || 'No email address';
    const pending = select('pending-email');
    pending.hidden = !user.new_email;
    pending.textContent = user.new_email ? `Awaiting confirmation for ${user.new_email}.` : '';
  }

  function resetPasswordForm() {
    passwordForm.reset();
    select('current-fields').hidden = select('code-fields').hidden = true;
    currentPassword.required = code.required = false;
    confirmation.setCustomValidity('');
  }

  async function readProfile(work, refreshed = false) {
    name.disabled = nameButton.disabled = true;
    say(nameStatus, 'Loading display name…');
    if (!refreshed) membershipStatus.textContent = 'Loading memberships…';
    try {
      const { data, error } = await work.client.rpc('read_my_control_room_account').abortSignal(work.request.signal);
      if (!isOpen(work)) return;
      if (error || data?.user_id !== work.user.id || !Array.isArray(data.memberships)) {
        throw error ?? new Error('Account unavailable');
      }
      work.expectedName = data.display_name;
      name.value = data.display_name ?? '';
      name.disabled = nameButton.disabled = false;
      say(nameStatus, refreshed ? 'The display name changed. The current name is loaded. Edit it again if needed.' : '', refreshed);
      const items = data.memberships.map(row => {
        const item = document.createElement('li');
        item.className = 'account-organization';
        const heading = document.createElement('strong');
        heading.textContent = row.name;
        const details = document.createElement('span');
        details.className = 'account-org-meta';
        details.textContent = `${label(row.role)} · ${label(row.status)} membership`;
        if (row.organization_status !== 'active') details.append(` · ${label(row.organization_status)} organization`);
        item.append(heading, details);
        return item;
      });
      memberships.replaceChildren(...items);
      say(membershipStatus, items.length ? '' : 'No organizations are assigned to this account.');
    } catch {
      if (!isOpen(work)) return;
      say(nameStatus, 'Could not load your display name. Close My Account and try again.', true);
      say(membershipStatus, 'Could not load your memberships.', true);
    }
  }

  function open(client, user) {
    if (!client || !user || dialog.open) return;
    const work = { client, user, request: new AbortController(), expectedName: null, busy: false };
    active = work;
    dialog.showModal();
    syncUser(user);
    void readProfile(work);
    // A confirmation completed in another tab can change the server-side email.
    void client.auth.getUser().then(({ data }) => {
      if (!isOpen(work) || work.hasSubmitted || data.user?.id !== work.user.id) return;
      syncUser(data.user);
      onUser(data.user);
    }).catch(() => {});
  }

  function close(restoreFocus = false) {
    if (!active && !dialog.open) return;
    active?.request.abort();
    active = undefined;
    if (dialog.open) dialog.close();
    profileForm.reset();
    emailForm.reset();
    resetPasswordForm();
    name.disabled = nameButton.disabled = true;
    for (const form of [emailForm, passwordForm]) {
      for (const button of form.querySelectorAll('button')) button.disabled = false;
    }
    for (const feedback of [nameStatus, emailStatus, passwordStatus, membershipStatus]) say(feedback, '');
    memberships.replaceChildren();
    select('email').textContent = select('pending-email').textContent = '';
    select('pending-email').hidden = true;
    if (restoreFocus) onClose();
  }

  async function perform(button, feedback, message, operation) {
    const work = active;
    if (!isOpen(work) || work.busy || button.disabled) return;
    work.busy = button.disabled = true;
    work.hasSubmitted = true;
    say(feedback, message);
    try {
      const { data, error } = await work.client.auth.getUser();
      if (!isOpen(work)) return;
      if (error || data.user?.id !== work.user.id) {
        say(feedback, 'Your sign-in couldn’t be verified. Sign in again before making changes.', true);
        return;
      }
      syncUser(data.user);
      onUser(data.user);
      await operation(work);
    } catch {
      if (isOpen(work)) say(feedback, 'The request couldn’t be completed. Check your connection and try again.', true);
    } finally {
      if (isOpen(work)) {
        work.busy = false;
        button.disabled = button === nameButton && name.disabled;
      }
    }
  }

  profileForm.addEventListener('submit', event => {
    event.preventDefault();
    const displayName = name.value.trim();
    void perform(nameButton, nameStatus, 'Saving display name…', async work => {
      const { data, error } = await work.client.rpc('save_control_room_display_name', {
        target_user: work.user.id, new_display_name: displayName, expected_display_name: work.expectedName,
      });
      if (!isOpen(work)) return;
      if (error?.code === '40001') {
        await readProfile(work, true);
        return;
      }
      if (error) throw error;
      work.expectedName = data;
      name.value = data ?? '';
      say(nameStatus, data ? 'Display name saved.' : 'Display name cleared.');
    });
  });

  emailForm.addEventListener('submit', event => {
    event.preventDefault();
    const email = select('new-email').value.trim();
    void perform(emailForm.querySelector('button'), emailStatus, 'Requesting email confirmation…', async work => {
      if (email.toLowerCase() === work.user.email?.toLowerCase()) {
        say(emailStatus, 'Enter an address different from your current email.', true);
        return;
      }
      const { data, error } = await work.client.auth.updateUser({ email }, { emailRedirectTo: verificationUrl });
      if (!isOpen(work)) return;
      if (error) {
        say(emailStatus, error.status === 429 ? 'Wait a few minutes before trying again.'
          : error.code === 'insufficient_aal' ? 'Complete the account’s additional sign-in verification first. Contact the Tech Crew if you need help.'
            : 'This address couldn’t be updated. Check the address and try again or contact the Tech Crew.', true);
        return;
      }
      syncUser(data.user);
      onUser(data.user);
      emailForm.reset();
      say(emailStatus, 'Check your current and new inboxes. Follow the confirmation instructions in each email you receive.');
    });
  });

  passwordForm.addEventListener('input', () => confirmation.setCustomValidity(''));
  passwordForm.addEventListener('submit', event => {
    event.preventDefault();
    if (password.value !== confirmation.value) {
      confirmation.setCustomValidity('The passwords don’t match.');
      confirmation.reportValidity();
      return;
    }
    const attributes = { password: password.value };
    if (currentPassword.value) attributes.current_password = currentPassword.value;
    if (code.value.trim()) attributes.nonce = code.value.trim();
    void perform(passwordForm.querySelector('button[type="submit"]'), passwordStatus, 'Saving password…', async work => {
      const { data, error } = await work.client.auth.updateUser(attributes);
      if (!isOpen(work)) return;
      if (!error) {
        resetPasswordForm();
        syncUser(data.user);
        onUser(data.user);
        say(passwordStatus, 'Password changed.');
        return;
      }
      if (['current_password_required', 'current_password_mismatch'].includes(error.code)) {
        select('current-fields').hidden = false;
        select('current-label').textContent = 'Current password';
        currentPassword.required = true;
        currentPassword.focus();
        code.value = '';
        say(passwordStatus, attributes.nonce ? 'Enter your current password and request a fresh verification code.'
          : 'Enter your current password to continue.', true);
      } else if (['reauthentication_needed', 'reauthentication_not_valid'].includes(error.code)) {
        select('code-fields').hidden = false;
        if (!currentPassword.required) {
          select('current-fields').hidden = false;
          select('current-label').textContent = 'Current password (if you have one)';
        }
        code.required = true;
        code.value = '';
        if (error.code === 'reauthentication_not_valid') {
          code.focus();
          say(passwordStatus, 'That code is invalid or expired. Try again or request a new code.', true);
        } else {
          select('send-code').focus();
          say(passwordStatus, 'Request a verification code, then enter it to save your password.', true);
        }
      } else {
        const message = passwordPolicyMessage(error) ?? (error.code === 'insufficient_aal'
          ? 'Complete the account’s additional sign-in verification first. Contact the Tech Crew if you need help.'
          : 'Your password couldn’t be changed. Try again or contact the Tech Crew.');
        if (error.code === 'same_password' && attributes.nonce) {
          code.value = '';
          say(passwordStatus, `${message} Request a fresh verification code before retrying.`, true);
        } else say(passwordStatus, message, true);
      }
    });
  });

  select('send-code').addEventListener('click', event => {
    void perform(event.currentTarget, passwordStatus, 'Requesting a verification code…', async work => {
      const { error } = await work.client.auth.reauthenticate();
      if (!isOpen(work)) return;
      if (error) {
        say(passwordStatus, error.status === 429 ? 'Wait a few minutes before requesting another code.'
          : 'A verification code couldn’t be sent. Try again or contact the Tech Crew.', true);
        return;
      }
      code.value = '';
      code.focus();
      say(passwordStatus, 'Enter the verification code sent to your current sign-in email.');
    });
  });

  dialog.querySelector('#close-my-account').addEventListener('click', () => close(true));
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close(true);
  });
  return { open, close };
}
