const $ = id => document.getElementById(id);
const folders = { inbox: 'Inbox', unread: 'Unread', sent: 'Sent', archived: 'Archived' };
const standalone = document.documentElement.hasAttribute('data-sample');
const view = { accounts: [], account: '', folder: 'inbox', q: '', page: '', previous: [], next: null };
let normalAccounts = [];
let oauthConfigured = false;
let hosted = false;
let unreadCounts = {};
let loading = false;
let inboxRequest = 0;
let detailRequest = 0;
let replyRequest = 0;
let opened;
let editing;
let demoRows = null;
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const stamp = value => value ? dates.format(new Date(value)) : '—';
const query = fields => new URLSearchParams(fields).toString();
const known = email => view.accounts.find(account => account.email === email);

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value != null) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function notice(message, error = false) {
  const element = $('notice');
  element.hidden = !message;
  element.classList.toggle('error', error);
  element.textContent = message;
}

function sampleData() {
  const enrollment = 'enrollment@hipposwim.example';
  const lessons = 'lessons@hipposwim.example';
  const samples = [
    ['Ava Miller', 'ava@example.com', enrollment, 'Saturday beginner lessons', 'Hi Hippo Swim, do you have space in the Saturday morning beginner class for my five-year-old?', false, 'No reply found'],
    ['Jordan Lee', 'jordan@example.com', lessons, 'Makeup class for Thursday', 'We missed Thursday’s class. Is there a makeup session next week? Thanks!', false, 'No reply found'],
    ['Maya Rivera', 'maya@example.com', enrollment, 'First lesson questions', 'We’re excited for our first lesson. Should we bring goggles and a towel?', true, 'Linked reply'],
    ['Chris Park', 'chris@example.com', lessons, 'Moving to the next swim level', 'Could you share which class follows the beginner program?', true, 'No reply found'],
    ['Taylor Kim', 'taylor@example.com', enrollment, 'Sibling class times', 'Are there back-to-back classes for two siblings on Sunday?', true, 'Later sent in thread']
  ];
  const sent = [];
  const rows = samples.map(([name, sender, account, subject, body, read, confidence], index) => {
    const received = Date.now() - (index + 1) * 3600000;
    const from = name + ' <' + sender + '>';
    const id = String(index + 1);
    const reply = confidence === 'No reply found' ? null : received + 600000;
    const replies = reply ? [{ id: 'reply-' + id, sentAt: reply }] : [];
    if (reply) sent.push({
      id: replies[0].id, account, from: account, to: from, subject, body: index === 2
        ? 'Hi Maya, please bring a towel. Goggles are optional for the first lesson.'
        : 'Hi Taylor, we have two openings in our Sunday classes.',
      read: true, inbox: false, outgoing: true, confidence: 'Sent', received: reply, attachments: []
    });
    return { id, from, replyTo: from, account, subject, body, read, confidence, inbox: true, received, reply, replied: Boolean(reply), replies, attachments: [] };
  });
  return {
    accounts: [enrollment, lessons].map(email => ({ email, writable: true, connection: 'sample' })),
    rows: [...rows, ...sent]
  };
}

function demoApi(url, options) {
  const parsed = new URL(url, 'http://localhost:3000');
  const params = parsed.searchParams;
  const body = options.body || {};
  const message = demoRows.find(row => row.id === (params.get('id') || body.id) && row.account === (params.get('account') || body.account));
  if (parsed.pathname === '/api/mail') {
    const account = params.get('account');
    const folder = params.get('folder');
    const search = (params.get('q') || '').toLowerCase();
    const rows = demoRows.filter(row => (!account || row.account === account) && (
      folder === 'sent' ? row.outgoing : folder === 'archived' ? !row.inbox && !row.outgoing : row.inbox && (folder !== 'unread' || !row.read)
    ) && (!search || [row.subject, row.from, row.body].join(' ').toLowerCase().includes(search)));
    const counts = Object.fromEntries(view.accounts.map(entry => [entry.email, demoRows.filter(row => row.account === entry.email && row.inbox && !row.read).length]));
    return { rows, counts, next: null, failures: [] };
  }
  if (parsed.pathname === '/api/message' && options.method === 'PATCH' && message) {
    if (body.action === 'read' || body.action === 'unread') message.read = body.action === 'read';
    else message.inbox = body.action === 'restore';
    return;
  }
  if (parsed.pathname === '/api/message' && message) return { ...message };
  if (parsed.pathname === '/api/send') {
    const received = Date.now();
    const replyId = String(received);
    if (message) {
      message.replies.unshift({ id: replyId, sentAt: received });
      message.reply = received;
      message.replied = true;
      message.confidence = 'Linked reply';
    }
    demoRows.unshift({
      id: replyId, account: body.account, from: body.account, to: message?.replyTo || body.to,
      subject: message?.subject || body.subject, body: body.body, read: true, inbox: false, outgoing: true,
      confidence: 'Sent', received, attachments: []
    });
    return message ? { replyId } : undefined;
  }
  throw new Error('This action requires a connected Gmail account.');
}

async function api(url, options = {}) {
  if (demoRows) return demoApi(url, options);
  const response = await fetch(url, {
    method: options.method,
    ...(options.body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) } : {})
  });
  if (response.status === 204) return;
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && data.signIn) {
    location.assign('/login');
    throw new Error(data.error);
  }
  if (!response.ok) throw new Error(data.error || 'The dashboard request failed (' + response.status + ').');
  return data;
}

function mailboxColors() {
  const paletteSize = 14;
  const colors = new Map();
  const used = new Set();
  for (const { email } of view.accounts) {
    let hash = 0;
    for (const character of email) hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
    let color = hash % paletteSize;
    while (used.size < paletteSize && used.has(color)) color = (color + 1) % paletteSize;
    used.add(color);
    colors.set(email, color);
  }
  return colors;
}

function renderNavigation() {
  const all = { email: '', label: 'All accounts' };
  const colors = mailboxColors();
  const focused = $('accounts').contains(document.activeElement) ? document.activeElement?.dataset.account : undefined;
  $('accounts').replaceChildren();
  for (const [index, account] of [all, ...view.accounts].entries()) {
    const button = node('button');
    button.type = 'button';
    button.dataset.account = account.email;
    button.title = account.email || 'All accounts';
    button.setAttribute('aria-pressed', String(account.email === view.account));
    const marker = index ? node('span', null, 'mailbox-dot') : node('span', '◫');
    if (index) marker.dataset.mailboxColor = colors.get(account.email);
    button.append(marker, node('span', account.label || account.email, 'side-email'));
    button.firstElementChild.setAttribute('aria-hidden', 'true');
    const count = unreadCounts[account.email];
    if (Number.isInteger(count) && count > 0) {
      const badge = node('span', count, 'unread-count');
      badge.setAttribute('aria-label', count + ' unread');
      badge.title = count + ' unread inbox messages';
      button.append(badge);
    }
    button.onclick = () => {
      view.account = account.email;
      resetList();
    };
    $('accounts').append(button);
    if (focused === account.email) button.focus({ preventScroll: true });
  }
  for (const button of $('folders').querySelectorAll('button')) {
    if (button.dataset.folder === view.folder) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('compose').hidden = !view.accounts.some(account => account.writable);
  $('connection-state').textContent = demoRows ? 'Sample inbox' : hosted ? 'Hosted workspace' : 'Local workspace';
}

function showEmpty(title, message, showActions = false) {
  $('table-wrap').hidden = true;
  $('empty').hidden = false;
  $('empty-title').textContent = title;
  $('empty-copy').textContent = message;
  $('empty-actions').hidden = !showActions;
}

function renderRows(rows) {
  const tbody = $('rows');
  const colors = mailboxColors();
  tbody.replaceChildren();
  $('count').textContent = rows.length;
  $('unread').textContent = rows.filter(message => !message.read).length;
  $('unanswered').textContent = rows.filter(message => !message.outgoing && !message.replied && message.confidence === 'No reply found').length;
  for (const message of rows) {
    const row = node('tr');
    const subject = node('button', message.subject || '(No subject)', 'email-link');
    subject.type = 'button';
    subject.onclick = () => openMessage(message);
    const address = message.outgoing ? 'To: ' + message.to : message.from;
    const email = node('td');
    email.append(subject, node('span', address, 'from'));
    const account = node('td');
    const badge = node('span', message.account, 'account-badge');
    badge.dataset.mailboxColor = colors.get(message.account);
    account.append(badge);
    const read = node('td');
    read.append(node('span', message.read ? 'Read' : 'Unread', 'pill ' + (message.read ? 'read' : 'unread')));
    const reply = node('td');
    const hasReplies = Boolean(message.replies?.length);
    const replyLabel = node(hasReplies ? 'button' : 'span', message.confidence,
      'pill' + (message.confidence === 'No reply found' ? ' waiting' : '') + (hasReplies ? ' reply-link' : ''));
    if (hasReplies) {
      replyLabel.type = 'button';
      replyLabel.setAttribute('aria-label', 'View ' + message.confidence.toLowerCase() + ' for ' + (message.subject || 'message'));
      replyLabel.onclick = () => openReplies(message);
    }
    reply.append(replyLabel);
    if (message.reply) reply.append(node('span', stamp(message.reply), 'reply-date'));
    row.append(email, account, read, reply, node('td', stamp(message.received)));
    tbody.append(row);
  }
  $('table-wrap').hidden = rows.length === 0;
  $('empty').hidden = rows.length !== 0;
}

function resetList() {
  view.page = '';
  view.previous = [];
  load();
}

async function load(quiet = false) {
  const ticket = ++inboxRequest;
  renderNavigation();
  $('folder-title').textContent = folders[view.folder];
  $('view-description').textContent = view.account || 'All connected accounts';
  $('list-caption').textContent = view.account ? '25 messages per page' : 'Up to 15 recent matches per account';
  if (!quiet) {
    $('previous').disabled = true;
    $('next').disabled = true;
    $('status').textContent = '';
    $('count').textContent = $('unread').textContent = $('unanswered').textContent = '—';
  }
  if (!view.accounts.length) {
    loading = false;
    return showEmpty('Connect Your Gmail', 'See new messages, read status, and replies across your Gmail accounts.', true);
  }
  if (!quiet) showEmpty('Loading messages…', '');
  loading = true;
  try {
    const result = await api('/api/mail?' + query({ account: view.account, folder: view.folder, q: view.q, page: view.page }));
    if (ticket !== inboxRequest) return;
    unreadCounts = { ...unreadCounts, ...result.counts };
    renderNavigation();
    renderRows(result.rows);
    if (!result.rows.length) {
      if (result.failures.length) showEmpty('No messages loaded', 'Check the accounts listed below and reconnect if needed.');
      else showEmpty('No matching messages', 'Try another mailbox or change your search.');
    }
    view.next = result.next;
    $('previous').disabled = view.previous.length === 0;
    $('next').disabled = !view.next;
    $('status').textContent = result.failures.length ? 'Could not load: ' + result.failures.join(', ') + '. Select an account for details.' : '';
  } catch (error) {
    if (ticket !== inboxRequest) return;
    $('previous').disabled = view.previous.length === 0;
    if (quiet) $('status').textContent = error.message;
    else showEmpty('Unable to load email', error.message);
  } finally {
    if (ticket === inboxRequest) loading = false;
  }
}

function refreshDetail() {
  const writable = known(opened.account)?.writable;
  $('message-subject').textContent = opened.subject || '(No subject)';
  $('message-meta').textContent = (opened.outgoing ? 'To: ' + opened.to : 'From: ' + opened.from) + ' · ' + opened.account + ' · ' + stamp(opened.received) + ' · ' + (opened.read ? 'Read' : 'Unread') + (opened.outgoing ? '' : ' · ' + (opened.replyStatus || opened.confidence));
  $('message-body').textContent = (opened.snippetOnly ? 'Gmail preview\n\n' : '') + opened.body;
  $('reply').hidden = !writable || opened.outgoing;
  const replyCount = opened.replies?.length || 0;
  $('view-replies').hidden = !replyCount;
  $('view-replies').textContent = replyCount > 1 ? 'View replies (' + replyCount + ')' : 'View reply';
  $('toggle-read').hidden = $('archive').hidden = !writable;
  $('toggle-read').textContent = opened.read ? 'Mark unread' : 'Mark read';
  $('archive').hidden = !writable || (!opened.inbox && opened.outgoing);
  $('archive').textContent = opened.inbox ? 'Archive' : 'Move to inbox';
  renderAttachments('attachments', opened.account, opened);
}

function renderAttachments(elementId, account, message) {
  const list = $(elementId);
  list.replaceChildren();
  for (const attachment of message.attachments) {
    const link = node('a', attachment.name);
    link.href = '/api/attachment?' + query({ account, id: message.id, attachment: attachment.id });
    link.download = '';
    const item = node('li');
    item.append(link);
    list.append(item);
  }
}

function openReplies(message) {
  const { account, replies } = message;
  if (!replies?.length) return;
  const select = $('reply-selection');
  select.replaceChildren(...replies.map(({ id, sentAt }) => {
    const option = node('option', sentAt ? stamp(sentAt) : 'Just sent');
    option.value = id;
    return option;
  }));
  $('reply-picker').hidden = replies.length < 2;
  select.onchange = () => loadReply(account, select.value);
  $('reply-detail').showModal();
  loadReply(account, select.value);
}

async function loadReply(account, id) {
  const ticket = ++replyRequest;
  $('reply-title').textContent = 'Sent Reply';
  $('reply-meta').textContent = '';
  $('reply-body').hidden = true;
  $('reply-attachments').replaceChildren();
  $('reply-status').textContent = 'Loading reply…';
  try {
    const reply = await api('/api/message?' + query({ account, id }));
    if (ticket !== replyRequest || !$('reply-detail').open) return;
    $('reply-title').textContent = reply.subject || 'Sent Reply';
    $('reply-meta').textContent = 'From: ' + (reply.from || account) + '\nTo: ' + (reply.to || '—') + '\nSent: ' + stamp(reply.received);
    $('reply-body').textContent = (reply.snippetOnly ? 'Gmail preview\n\n' : '') + reply.body;
    $('reply-body').hidden = false;
    $('reply-status').textContent = '';
    renderAttachments('reply-attachments', account, reply);
  } catch (error) {
    if (ticket === replyRequest && $('reply-detail').open) $('reply-status').textContent = error.message;
  }
}

async function openMessage(row) {
  const ticket = ++detailRequest;
  $('status').textContent = 'Opening message…';
  const activeInbox = inboxRequest;
  try {
    const message = await api('/api/message?' + query({ account: row.account, id: row.id }));
    if (ticket !== detailRequest || activeInbox !== inboxRequest) return;
    opened = { ...message, account: row.account, replyStatus: row.confidence, replies: row.replies || [] };
    $('status').textContent = '';
    $('detail-status').textContent = '';
    refreshDetail();
    $('detail').showModal();
    if (!opened.read && known(opened.account)?.writable) await changeMessage('read');
  } catch (error) {
    if (ticket === detailRequest && activeInbox === inboxRequest) $('status').textContent = error.message;
  }
}

async function changeMessage(action) {
  const target = opened;
  $('toggle-read').disabled = $('archive').disabled = $('reply').disabled = true;
  $('detail-status').textContent = 'Saving…';
  try {
    await api('/api/message', { method: 'PATCH', body: { account: target.account, id: target.id, action } });
    $('detail-status').textContent = '';
    if (action === 'archive' || action === 'restore') {
      if (opened === target) $('detail').close();
      if (!demoRows) notice(action === 'archive' ? 'Message archived.' : 'Message moved to inbox.');
    } else if (opened === target) {
      opened.read = action === 'read';
      refreshDetail();
    }
    load(true);
  } catch (error) {
    $('detail-status').textContent = action === 'read' ? 'Could not mark this message as read. ' + error.message : error.message;
  } finally {
    $('toggle-read').disabled = $('archive').disabled = $('reply').disabled = false;
  }
}

function compose(reply = null) {
  const senders = view.accounts.filter(account => account.writable);
  if (!senders.length) return;
  editing = reply;
  $('editor-title').textContent = reply ? 'Reply' : 'New email';
  $('sender').replaceChildren(...senders.map(account => {
    const option = node('option', account.email);
    option.value = account.email;
    return option;
  }));
  $('sender').value = reply?.account || (known(view.account)?.writable ? view.account : senders[0].email);
  $('sender').disabled = Boolean(reply);
  $('recipient').readOnly = $('send-subject').readOnly = Boolean(reply);
  $('recipient').value = reply ? (reply.replyTo || reply.from) : '';
  $('send-subject').value = reply?.subject || '';
  $('send-body').value = '';
  $('send-status').textContent = '';
  $('editor').showModal();
  $(reply ? 'send-body' : 'recipient').focus();
}

function renderManage() {
  const list = $('manage-list');
  list.replaceChildren();
  if (!view.accounts.length) list.append(node('p', 'No connected Gmail accounts.'));
  for (const account of view.accounts) {
    const row = node('div', null, 'manage-row');
    const label = account.connection === 'imap' ? ' · Read-only' : account.connection === 'sample' || account.writable ? '' : ' · Read-only';
    const name = node('span', account.email + label);
    const button = node('button', 'Disconnect', 'button secondary');
    button.type = 'button';
    button.hidden = Boolean(demoRows);
    button.onclick = async () => {
      if (!window.confirm('Disconnect ' + account.email + ' from this dashboard?')) return;
      button.disabled = true;
      try {
        await api('/api/accounts?' + query({ account: account.email }), { method: 'DELETE' });
        view.accounts = view.accounts.filter(entry => entry.email !== account.email);
        normalAccounts = view.accounts;
        delete unreadCounts[account.email];
        if (view.account === account.email) view.account = '';
        renderManage();
        resetList();
      } catch (error) {
        $('manage-status').textContent = error.message;
      } finally {
        button.disabled = false;
      }
    };
    row.append(name, button);
    list.append(row);
  }
}

function startDemo() {
  const data = sampleData();
  demoRows = data.rows;
  view.accounts = data.accounts;
  unreadCounts = {};
  view.account = '';
  view.folder = 'inbox';
  view.q = $('query').value = '';
  notice('Sample inbox. Actions affect sample messages only.');
  if (!standalone) {
    const exit = node('button', 'Exit sample inbox', 'button secondary');
    exit.type = 'button';
    exit.onclick = () => {
      demoRows = null;
      view.accounts = normalAccounts;
      unreadCounts = {};
      view.account = '';
      view.folder = 'inbox';
      view.q = $('query').value = '';
      notice('');
      resetList();
    };
    $('notice').append(exit);
  }
  resetList();
}

$('folders').addEventListener('click', event => {
  const button = event.target.closest('button[data-folder]');
  if (!button) return;
  view.folder = button.dataset.folder;
  resetList();
});
$('search').onsubmit = event => {
  event.preventDefault();
  view.q = $('query').value.trim();
  resetList();
};
$('query').maxLength = 300;
$('previous').onclick = () => {
  if (!view.previous.length) return;
  view.page = view.previous.pop();
  load();
};
$('next').onclick = () => {
  if (!view.next) return;
  view.previous.push(view.page);
  view.page = view.next;
  load();
};
$('refresh').onclick = resetList;
$('demo').onclick = startDemo;
$('compose').onclick = () => compose();
function gmailSetupMessage() {
  return hosted
    ? 'To connect Gmail, set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in your Render service and redeploy.'
    : 'To connect Gmail, set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the app’s .env file and restart it.';
}
function openAccounts() {
  $('manage-status').textContent = demoRows ? 'Open the running dashboard to connect Gmail.' : oauthConfigured ? '' : gmailSetupMessage();
  $('oauth-form').hidden = !oauthConfigured || Boolean(demoRows);
  renderManage();
  $('account-dialog').showModal();
}
function connectGmail() {
  if (oauthConfigured && !demoRows) $('oauth-form').requestSubmit();
  else openAccounts();
}
$('manage').onclick = openAccounts;
$('connect-gmail').onclick = $('connect-first').onclick = connectGmail;
$('reply').onclick = () => compose(opened);
$('view-replies').onclick = () => openReplies(opened);
$('toggle-read').onclick = () => changeMessage(opened.read ? 'unread' : 'read');
$('archive').onclick = () => changeMessage(opened.inbox ? 'archive' : 'restore');
for (const button of document.querySelectorAll('[data-close]')) {
  button.onclick = () => {
    if (button.dataset.close === 'editor' && $('send').disabled) return;
    $(button.dataset.close).close();
  };
}
$('editor').addEventListener('cancel', event => {
  if ($('send').disabled) event.preventDefault();
});
$('send-form').onsubmit = async event => {
  event.preventDefault();
  const request = {
    account: $('sender').value,
    to: $('recipient').value,
    subject: $('send-subject').value,
    body: $('send-body').value,
    ...(editing ? { id: editing.id } : {})
  };
  $('send').disabled = true;
  $('send-status').textContent = 'Sending…';
  try {
    const result = await api('/api/send', { method: 'POST', body: request });
    $('editor').close();
    if (editing && opened === editing && result?.replyId) {
      opened.replies = [{ id: result.replyId, sentAt: null }, ...opened.replies.filter(reply => reply.id !== result.replyId)];
      opened.replyStatus = 'Linked reply';
      refreshDetail();
      $('detail-status').textContent = 'Reply sent.';
    } else if (!demoRows) {
      notice('Email sent from ' + request.account + '.');
    }
    load(true);
  } catch (error) {
    $('send-status').textContent = error.message;
  } finally {
    $('send').disabled = false;
  }
};

async function start() {
  if (standalone) return startDemo();
  try {
    const data = await api('/api/accounts');
    oauthConfigured = data.configured;
    hosted = data.hosted;
    $('logout-form').hidden = !hosted;
    normalAccounts = view.accounts = data.accounts;
    const params = new URLSearchParams(location.search);
    const setup = params.get('setup');
    const connected = params.get('connected');
    const messages = {
      needed: gmailSetupMessage(),
      expired: 'The connection attempt expired. Click Connect Gmail to start again.',
      denied: 'Google sign-in did not finish. Check your test-user access and try again.',
      permission: 'Google did not grant email management access. Reconnect and allow the Gmail permission.',
      failed: 'Gmail could not be connected. Check the OAuth settings and Gmail API, then try again.'
    };
    if (setup && Object.hasOwn(messages, setup)) notice(messages[setup], true);
    else if (connected && known(connected)) notice(connected + ' connected.');
    if (location.search) history.replaceState({}, '', '/');
    await load();
  } catch (error) {
    showEmpty('Dashboard unavailable', error.message);
  }
}
start();
setInterval(() => {
  const focusedInMessages = document.activeElement?.closest('.mail-panel');
  if (!demoRows && !loading && !document.hidden && !view.page && !focusedInMessages && !document.querySelector('dialog[open]') && view.accounts.length) load(true);
}, 60000);
