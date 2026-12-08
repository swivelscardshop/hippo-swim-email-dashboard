if (new URLSearchParams(location.search).has('invalid')) {
  document.getElementById('sign-in-error').hidden = false;
  document.getElementById('password').focus();
}
