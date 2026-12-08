require('dotenv').config({ path: require('node:path').join(__dirname, '.env') });

const express = require('express');
const { google } = require('googleapis');
const { convert } = require('html-to-text');
const { createImap } = require('./imap');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { installHostedAuth, readCookie, sessionCookie } = require('./hosted-auth');

const localBase = 'http://localhost:3000';
const scope = 'https://www.googleapis.com/auth/gmail.modify';
const metadataHeaders = ['From', 'To', 'Reply-To', 'Subject', 'Message-ID', 'In-Reply-To', 'References'];
const folders = { inbox: 'INBOX', unread: 'INBOX', sent: 'SENT', archived: null };
const mailbox = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+$/i;
const header = (message, name) => message.payload?.headers?.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || '';
const date = message => Number(message.internalDate) || 0;
const has = (message, label) => message.labelIds?.includes(label);
const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);
const problem = (status, message) => Object.assign(new Error(message), { status, public: true });

function runtime(env = process.env) {
  const externalUrl = env.APP_ORIGIN || env.RENDER_EXTERNAL_URL;
  const hosted = Boolean(externalUrl || env.RENDER === 'true');
  const base = hosted && externalUrl ? new URL(externalUrl) : new URL(localBase);
  if (hosted && (!externalUrl || base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash)) {
    throw new Error('Set APP_ORIGIN to the deployed HTTPS origin, with no path.');
  }
  const port = Number(env.PORT || (hosted ? 10000 : 3000));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
  if (!hosted) {
    return { base: new URL(port === 3000 ? localBase : 'http://localhost:' + port), port, directory: __dirname, hosted: false };
  }
  const ownerEmail = env.DASHBOARD_GOOGLE_EMAIL?.trim().toLowerCase();
  if (!ownerEmail || !mailbox.test(ownerEmail)) {
    throw new Error('Set DASHBOARD_GOOGLE_EMAIL to the owner’s Gmail or Google Workspace address.');
  }
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET for Google sign-in.');
  }
  if (!env.APP_STORAGE_SECRET || env.APP_STORAGE_SECRET.length < 32) {
    throw new Error('Set APP_STORAGE_SECRET to a stable, randomly generated secret of at least 32 characters.');
  }
  if (!env.DATA_DIR || !path.isAbsolute(env.DATA_DIR)) {
    throw new Error('Set DATA_DIR to the absolute path of the mounted persistent disk.');
  }
  fs.accessSync(env.DATA_DIR, fs.constants.R_OK | fs.constants.W_OK);
  if (!fs.statSync(env.DATA_DIR).isDirectory()) throw new Error('DATA_DIR must be a directory.');
  const key = crypto.createHash('sha256').update('Hippo Swim mailbox storage\0').update(env.APP_STORAGE_SECRET).digest();
  return { base, port, ownerEmail, clientId, clientSecret, key, directory: env.DATA_DIR, hosted };
}

function accountStore(directory, encryptionKey) {
  const encrypted = path.join(directory, 'accounts.enc');
  const keyFile = path.join(directory, 'accounts.key');
  const legacy = path.join(directory, 'accounts.json');
  let key = encryptionKey;
  function getKey() {
    if (key) return key;
    try {
      key = fs.readFileSync(keyFile);
    } catch (error) {
      if (error.code !== 'ENOENT' || fs.existsSync(encrypted)) throw error;
      try {
        fs.writeFileSync(keyFile, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      key = fs.readFileSync(keyFile);
    }
    return key;
  }

  let accounts = new Map();
  if (fs.existsSync(encrypted)) {
    const bytes = fs.readFileSync(encrypted);
    const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    accounts = new Map(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])));
  }

  function save(next) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify([...next])), cipher.final()]);
    const temporary = encrypted + '.' + crypto.randomBytes(8).toString('hex');
    try {
      fs.writeFileSync(temporary, Buffer.concat([iv, cipher.getAuthTag(), data]), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, encrypted);
      accounts = next;
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }

  if (fs.existsSync(legacy)) {
    if (!fs.existsSync(encrypted)) save(new Map(Object.entries(JSON.parse(fs.readFileSync(legacy, 'utf8')))));
    fs.unlinkSync(legacy);
  }
  return {
    entries: () => [...accounts],
    get: email => accounts.get(email),
    set(email, tokens) {
      const next = new Map(accounts);
      if (tokens) next.set(email, tokens);
      else next.delete(email);
      save(next);
    }
  };
}

function canModify(tokens) {
  return tokens?.scope?.split(/\s+/).includes(scope) === true;
}

function summary(message, threadMessages) {
  const id = header(message, 'Message-ID');
  const laterSent = threadMessages.filter(item => has(item, 'SENT') && date(item) > date(message)).sort((a, b) => date(a) - date(b));
  const linked = laterSent.find(item => id && ['In-Reply-To', 'References'].some(name => header(item, name).split(/\s+/).includes(id)));
  const outgoing = has(message, 'SENT');
  const reply = linked || laterSent[0];
  return {
    id: message.id,
    subject: header(message, 'Subject'),
    from: header(message, 'From'),
    replyTo: header(message, 'Reply-To') || header(message, 'From'),
    to: header(message, 'To'),
    received: date(message),
    read: !has(message, 'UNREAD'),
    inbox: has(message, 'INBOX') === true,
    outgoing: outgoing === true,
    reply: outgoing || !reply ? null : date(reply),
    replied: !outgoing && Boolean(reply),
    confidence: outgoing ? 'Sent' : linked ? 'Linked reply' : reply ? 'Later sent in thread' : 'No reply found',
    snippet: message.snippet || ''
  };
}

function content(payload) {
  const attachments = [];
  const plain = [];
  const html = [];
  function visit(part) {
    if (part.filename && part.body?.attachmentId) {
      attachments.push({ name: part.filename, id: part.body.attachmentId });
      return;
    }
    if (part.mimeType === 'text/plain' && part.body?.data) {
      plain.push(Buffer.from(part.body.data, 'base64url').toString('utf8'));
    }
    if (part.mimeType === 'text/html' && part.body?.data) {
      html.push(Buffer.from(part.body.data, 'base64url').toString('utf8'));
    }
    for (const child of part.parts || []) visit(child);
  }
  if (payload) visit(payload);
  const body = plain.join('\n\n').trim() || (html.length ? convert(html.join('\n'), { wordwrap: false, selectors: [{ selector: 'img', format: 'skip' }] }) : '');
  return { body, attachments };
}

function encodeSubject(subject) {
  if (!/[^\x20-\x7e]/.test(subject) && subject.length <= 69) return subject;
  const words = [];
  let part = '';
  for (const character of subject) {
    if (Buffer.byteLength(part + character) > 42) {
      words.push(part);
      part = '';
    }
    part += character;
  }
  if (part) words.push(part);
  return words.map(word => '=?UTF-8?B?' + Buffer.from(word).toString('base64') + '?=').join('\r\n ');
}

function createApp({ config = runtime(), store = accountStore(config.directory, config.key), oauth, googleIdentity, gmailFactory, imap = createImap() } = {}) {
  const app = express();
  const publicDirectory = path.join(__dirname, 'public');
  const { host, origin } = config.base;
  const oauthCookie = config.hosted ? '__Secure-hippo_oauth' : 'hippo_oauth';
  const oauthCookieOptions = { httpOnly: true, secure: config.hosted, sameSite: 'lax', path: '/oauth/callback' };
  const clientId = config.clientId || process.env.GOOGLE_CLIENT_ID;
  const clientSecret = config.clientSecret || process.env.GOOGLE_CLIENT_SECRET;
  const configured = Boolean(clientId && clientSecret);
  const newOAuth = oauth || (() => new google.auth.OAuth2(clientId, clientSecret, origin + '/oauth/callback'));
  const newGoogleIdentity = googleIdentity || (() => new google.auth.OAuth2(clientId, clientSecret, origin + '/login/callback'));
  const makeClient = gmailFactory || (auth => google.gmail({ version: 'v1', auth }));
  function gmail(email, modify = false) {
    const tokens = store.get(email);
    if (!tokens) throw problem(404, 'This Gmail account is no longer connected.');
    if (modify && !canModify(tokens)) throw problem(403, 'Reconnect this Gmail account to enable changes.');
    const auth = newOAuth();
    auth.setCredentials(tokens);
    auth.on('tokens', updated => {
      const current = store.get(email);
      if (current?.refresh_token !== tokens.refresh_token || !current) return;
      store.set(email, { ...current, ...updated, refresh_token: updated.refresh_token || current.refresh_token });
    });
    return makeClient(auth).users;
  }

  app.disable('x-powered-by');
  app.get('/healthz', (req, res) => res.set('Cache-Control', 'no-store').type('text').send('ok'));
  app.use((req, res, next) => {
    if (req.headers.host !== host) return res.sendStatus(403);
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'none'",
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff'
    });
    if (config.hosted) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('Origin') !== origin) return res.sendStatus(403);
    next();
  });
  if (config.hosted) {
    installHostedAuth(app, { email: config.ownerEmail, clientId, key: config.key, newGoogleIdentity, publicDirectory });
  }
  app.use(express.json({ limit: '350kb' }));

  const states = new Map();
  app.post('/connect', wrap(async (req, res) => {
    if (!configured) return res.redirect(303, '/?setup=needed');
    const state = crypto.randomBytes(32).toString('hex');
    const verifier = crypto.randomBytes(48).toString('base64url');
    for (const [id, attempt] of states) if (attempt.expires < Date.now()) states.delete(id);
    if (states.size >= 32) throw problem(429, 'Too many sign-in attempts. Wait a few minutes and try again.');
    const session = config.hosted ? readCookie(req, sessionCookie) : null;
    states.set(state, { verifier, session, expires: Date.now() + 600000 });
    res.cookie(oauthCookie, state, { ...oauthCookieOptions, maxAge: 600000 });
    res.redirect(303, newOAuth().generateAuthUrl({
      access_type: 'offline', prompt: 'consent select_account', scope: [scope], state,
      code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url')
    }));
  }));

  app.get('/oauth/callback', wrap(async (req, res) => {
    const { state, code, error } = req.query;
    const attempt = states.get(state);
    const cookie = readCookie(req, oauthCookie);
    const session = config.hosted ? readCookie(req, sessionCookie) : null;
    if (!attempt || cookie !== state || attempt.session !== session || attempt.expires < Date.now()) return res.redirect('/?setup=expired');
    states.delete(state);
    res.clearCookie(oauthCookie, oauthCookieOptions);
    if (error || typeof code !== 'string') return res.redirect('/?setup=denied');
    try {
      const auth = newOAuth();
      const { tokens } = await auth.getToken({ code, codeVerifier: attempt.verifier });
      if (!canModify(tokens)) return res.redirect('/?setup=permission');
      auth.setCredentials(tokens);
      const { data } = await makeClient(auth).users.getProfile({ userId: 'me' });
      const email = data.emailAddress?.toLowerCase();
      if (!email || !tokens.refresh_token) return res.redirect('/?setup=failed');
      store.set(email, tokens);
      return res.redirect('/?connected=' + encodeURIComponent(email));
    } catch {
      return res.redirect('/?setup=failed');
    }
  }));

  app.get('/api/accounts', (req, res) => {
    res.json({ configured, hosted: config.hosted, accounts: store.entries().map(([email, tokens]) => ({
      email, writable: canModify(tokens), connection: tokens.type === 'imap' ? 'imap' : 'oauth'
    })) });
  });
  const connecting = new Set();
  app.post('/api/accounts', wrap(async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password.replace(/\s/g, '') : '';
    if (email.length > 254 || !mailbox.test(email) || !/^[a-z0-9]{16}$/i.test(password)) {
      throw problem(400, 'Enter your Gmail address and the 16-character Google app password.');
    }
    if (connecting.has(email) || connecting.size >= 3) throw problem(429, 'Please wait for the current connection attempt to finish.');
    connecting.add(email);
    try {
      const inbox = await imap.verify(email, password);
      if (!inbox) throw problem(403, 'Google did not make this account’s inbox available through IMAP.');
      store.set(email, { type: 'imap', password });
      res.status(201).json({ email, connection: 'imap', writable: false });
    } finally {
      connecting.delete(email);
    }
  }));
  app.delete('/api/accounts', (req, res) => {
    const email = String(req.query.account || '');
    if (store.get(email)) store.set(email, null);
    res.sendStatus(204);
  });

  async function list(email, folder, search, page, limit) {
    const tokens = store.get(email);
    if (tokens?.type === 'imap') return imap.list(email, tokens.password, folder, search, page, limit);
    const client = gmail(email);
    const query = [folder === 'unread' ? 'is:unread' : '', folder === 'archived' ? '-in:inbox -in:sent -in:drafts -in:spam -in:trash' : '', search].filter(Boolean).join(' ');
    const [listing, unreadCount] = await Promise.all([
      client.messages.list({
        userId: 'me', labelIds: folders[folder] ? [folders[folder]] : undefined,
        q: query || undefined, pageToken: page || undefined, maxResults: limit
      }),
      client.labels.get({ userId: 'me', id: 'INBOX' }).then(result => result.data.messagesUnread ?? null).catch(() => null)
    ]);
    const { data } = listing;
    const matches = (data.messages || []).filter(item => item.threadId);
    const threads = new Map();
    const rows = [];
    for (let start = 0; start < matches.length; start += 5) {
      const batch = await Promise.all(matches.slice(start, start + 5).map(async item => {
        if (!threads.has(item.threadId)) {
          threads.set(item.threadId, client.threads.get({
            userId: 'me', id: item.threadId, format: 'metadata', metadataHeaders
          }).then(result => result.data.messages || []).catch(error => {
            if (Number(error.response?.status) === 404) return [];
            throw error;
          }));
        }
        const messages = await threads.get(item.threadId);
        const message = messages.find(entry => entry.id === item.id);
        return message ? { ...summary(message, messages), account: email } : null;
      }));
      rows.push(...batch.filter(Boolean));
    }
    return { rows, next: data.nextPageToken || null, unreadCount };
  }

  app.get('/api/mail', wrap(async (req, res) => {
    const { account = '', folder = 'inbox', q = '', page = '' } = req.query;
    if (!Object.hasOwn(folders, folder) || typeof q !== 'string' || q.length > 300 || typeof page !== 'string') throw problem(400, 'Invalid mail filter.');
    if (account) {
      const result = await list(account, folder, q, page, 25);
      return res.json({ ...result, counts: { [account]: result.unreadCount }, failures: [] });
    }
    const emails = store.entries().map(([email]) => email);
    const rows = [];
    const failures = [];
    const counts = Object.create(null);
    for (let start = 0; start < emails.length; start += 3) {
      const batch = emails.slice(start, start + 3);
      const results = await Promise.allSettled(batch.map(email => list(email, folder, q, '', 15)));
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          rows.push(...result.value.rows);
          counts[batch[index]] = result.value.unreadCount;
        } else {
          failures.push(batch[index]);
          counts[batch[index]] = null;
        }
      });
    }
    rows.sort((a, b) => b.received - a.received);
    res.json({ rows, failures, counts, next: null });
  }));

  app.get('/api/message', wrap(async (req, res) => {
    const tokens = store.get(req.query.account);
    if (tokens?.type === 'imap') return res.json(await imap.get(req.query.account, tokens.password, req.query.id));
    const { data } = await gmail(req.query.account).messages.get({ userId: 'me', id: req.query.id, format: 'full' });
    const details = content(data.payload);
    res.json({ ...summary(data, []), ...details, body: details.body || data.snippet || 'No text preview available.', snippetOnly: !details.body });
  }));

  function download(res, name, bytes) {
    const filename = name.replace(/[\\/\x00-\x1f\x7f]/g, '_').slice(0, 180);
    return res.attachment(filename).type('application/octet-stream').send(bytes);
  }

  app.get('/api/attachment', wrap(async (req, res) => {
    const tokens = store.get(req.query.account);
    if (tokens?.type === 'imap') {
      if (typeof req.query.attachment !== 'string') throw problem(400, 'Attachment link is invalid.');
      const file = await imap.get(req.query.account, tokens.password, req.query.id, req.query.attachment);
      return download(res, file.name, file.bytes);
    }
    const client = gmail(req.query.account);
    const { data: message } = await client.messages.get({ userId: 'me', id: req.query.id, format: 'full' });
    const attachment = content(message.payload).attachments.find(file => file.id === req.query.attachment);
    if (!attachment) throw problem(404, 'Attachment not found.');
    const { data } = await client.messages.attachments.get({ userId: 'me', messageId: message.id, id: attachment.id });
    return download(res, attachment.name, Buffer.from(data.data || '', 'base64url'));
  }));

  app.patch('/api/message', wrap(async (req, res) => {
    const { account, id, action } = req.body || {};
    const labels = {
      read: { removeLabelIds: ['UNREAD'] }, unread: { addLabelIds: ['UNREAD'] },
      archive: { removeLabelIds: ['INBOX'] }, restore: { addLabelIds: ['INBOX'] }
    };
    if (!id || !Object.hasOwn(labels, action)) throw problem(400, 'Invalid message action.');
    await gmail(account, true).messages.modify({ userId: 'me', id, requestBody: labels[action] });
    res.sendStatus(204);
  }));

  app.post('/api/send', wrap(async (req, res) => {
    const { account, id, body } = req.body || {};
    if (typeof body !== 'string' || !body.trim() || Buffer.byteLength(body) > 200000) {
      throw problem(400, 'Enter a message under 200 KB.');
    }
    const client = gmail(account, true);
    let { to, subject } = req.body;
    let threading = [];
    let threadId;
    if (id) {
      const { data: original } = await client.messages.get({ userId: 'me', id, format: 'metadata', metadataHeaders });
      if (has(original, 'SENT')) throw problem(400, 'Open a received message to reply.');
      const sender = header(original, 'Reply-To') || header(original, 'From');
      to = sender.match(/<([^<>]+)>\s*$/)?.[1] || sender;
      subject = header(original, 'Subject');
      const parent = header(original, 'Message-ID');
      if (!/^<[^<>\s]+>$/.test(parent) || !original.threadId) throw problem(400, 'Gmail did not provide the original Message-ID. Use Compose to send a new email.');
      const references = (header(original, 'References').match(/<[^<>\s]+>/g) || []).filter(value => value !== parent).slice(-15);
      const folded = [...references, parent].map(value => '\r\n ' + value).join('');
      threading = ['In-Reply-To: ' + parent, 'References:' + folded];
      threadId = original.threadId;
    }
    if (typeof to !== 'string' || typeof subject !== 'string' || /[\r\n]/.test(to + subject) || subject.length > 250) {
      throw problem(400, 'Enter a valid recipient and a subject of up to 250 characters.');
    }
    const recipients = to.split(',').map(value => value.trim());
    const recipientHeader = recipients.join(',\r\n ');
    if (recipients.length > 25 || recipients.some(email => email.length > 254 || !mailbox.test(email))) {
      throw problem(400, 'Use up to 25 comma-separated email addresses.');
    }
    const mime = [
      'From: ' + account, 'To: ' + recipientHeader, 'Subject: ' + encodeSubject(subject), ...threading,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
      Buffer.from(body).toString('base64').match(/.{1,76}/g).join('\r\n')
    ].join('\r\n');
    await client.messages.send({ userId: 'me', requestBody: { raw: Buffer.from(mime).toString('base64url'), ...(threadId ? { threadId } : {}) } });
    res.sendStatus(204);
  }));

  app.use(express.static(publicDirectory));
  app.use((error, req, res, next) => {
    if (error.public) return res.status(error.status).json({ error: error.message });
    const status = Number(error.response?.status || error.status);
    const googleError = error.response?.data?.error;
    if (status === 413) return res.status(413).json({ error: 'The request is too large.' });
    if (status === 401 || googleError === 'invalid_grant' || googleError?.status === 'UNAUTHENTICATED') {
      return res.status(401).json({ error: 'Google authorization expired. Reconnect this Gmail account.' });
    }
    if (status === 403) return res.status(403).json({ error: 'Google denied access. Check that Gmail API is enabled, then reconnect and allow Gmail access.' });
    if (status === 404) return res.status(404).json({ error: 'This Gmail message is unavailable. Refresh the folder.' });
    if (status === 429) return res.status(429).json({ error: 'Gmail is limiting requests. Try again in a moment.' });
    console.error('Dashboard request failed', req.method, req.path, status || 'local error');
    res.status(500).json({ error: 'The request could not be completed. Refresh Gmail before retrying a send or message change.' });
  });
  return app;
}

if (require.main === module) {
  const config = runtime();
  const app = createApp({ config });
  app.listen(config.port, config.hosted ? '0.0.0.0' : '127.0.0.1', () => {
    console.log('Hippo Swim Email Dashboard → ' + config.base.origin);
  });
}

module.exports = { createApp, runtime };
