(() => {
  const status = document.getElementById('auth-status');
  if (location.protocol === 'file:') {
    const localApp = document.createElement('a');
    localApp.href = 'http://127.0.0.1:46119/';
    localApp.textContent = localApp.href;
    document.getElementById('user-login').href = localApp.href;
    document.getElementById('forgot-password-link').href = new URL('forgot-password/', localApp.href).href;
    status.replaceChildren('Run Start Control Room.cmd, then open ', localApp, ' to sign in.');
    return;
  }

  import(document.currentScript.dataset.entry).catch(error => {
    status.textContent = 'Control Room couldn’t load. Reload the page to try again.';
    status.classList.add('error');
    console.error(error);
  });
})();
