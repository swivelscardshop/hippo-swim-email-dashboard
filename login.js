if (new URLSearchParams(location.search).has('invalid')) {
  document.getElementById('sign-in-error').hidden = false;
  document.getElementById('password').focus();
}

const password = document.getElementById('password');
const toggle = document.getElementById('password-visibility');
toggle.hidden = false;
toggle.addEventListener('click', () => {
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  toggle.textContent = show ? 'Hide' : 'Show';
  toggle.setAttribute('aria-label', show ? 'Hide admin password' : 'Show admin password');
});
