const status = new URLSearchParams(location.search).get('status');
const messages = {
  expired: 'This sign-in attempt expired. Please try again.',
  cancelled: 'Google sign-in was cancelled. Please try again.',
  account: 'Choose the Google account authorized for this dashboard.',
  failed: 'Google sign-in could not finish. Please try again.'
};
if (Object.hasOwn(messages, status)) {
  const error = document.getElementById('sign-in-error');
  error.textContent = messages[status];
  error.hidden = false;
  history.replaceState(null, '', '/login');
}
