const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { convert } = require('html-to-text');

const maxMessageBytes = 15 * 1024 * 1024;
const messageFields = { uid: true, flags: true, envelope: true, internalDate: true, threadId: true };
const seen = '\\Seen';
const answered = '\\Answered';

function error(status, message) {
  return Object.assign(new Error(message), { status, public: true });
}

function address(entries = []) {
  return entries.map(({ address, name }) => name ? name + ' <' + address + '>' : address).join(', ');
}

function row(item, folder, validity) {
  return {
    id: [folder, validity, item.uid].join('.'),
    subject: item.envelope?.subject || '',
    from: address(item.envelope?.from),
    to: address(item.envelope?.to),
    replyTo: address(item.envelope?.replyTo || item.envelope?.from),
    received: new Date(item.internalDate || item.envelope?.date || 0).getTime(),
    read: item.flags?.has(seen) || false,
    inbox: folder === 'inbox' || folder === 'unread',
    outgoing: folder === 'sent',
    reply: null,
    replied: folder !== 'sent' && item.flags?.has(answered) === true,
    confidence: folder === 'sent' ? 'Sent' : item.flags?.has(answered) ? 'Marked answered' : 'No reply found'
  };
}

function messageIds(value = '') {
  return value.match(/<[^<>\s]+>/g) || [];
}

function withReply(message, item, { sent, checked, validity }) {
  if (!checked) return message.replied ? message : { ...message, confidence: 'Reply status unavailable' };
  const id = item.envelope?.messageId?.trim();
  const later = sent.filter(entry => entry.threadId === item.threadId && new Date(entry.internalDate).getTime() >= message.received);
  const linked = later.filter(entry => {
    const headers = entry.headers?.toString().replace(/\r?\n[ \t]+/g, ' ') || '';
    const references = headers.match(/^References:\s*(.*)$/im)?.[1];
    const parentIds = messageIds(entry.envelope?.inReplyTo);
    return id && (parentIds.length ? parentIds.includes(id) : messageIds(references).at(-1) === id);
  });
  const fallback = later.find(entry => new Date(entry.internalDate).getTime() > message.received);
  const replies = (linked.length ? linked : fallback ? [fallback] : []).map(entry => ({
    id: ['sent', validity, entry.uid].join('.'),
    sentAt: new Date(entry.internalDate).getTime()
  }));
  if (!replies.length) return message;
  return { ...message, reply: replies[0].sentAt, replies, replied: true, confidence: linked.length ? 'Linked reply' : 'Later sent in thread' };
}

function createImap(makeClient = options => new ImapFlow(options)) {
  async function session(email, password, run) {
    const client = makeClient({
      host: 'imap.gmail.com', port: 993, secure: true,
      auth: { user: email, pass: password },
      logger: false, disableAutoIdle: true, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000
    });
    client.on('error', () => {});
    const deadline = setTimeout(() => client.close(), 26000);
    deadline.unref?.();
    try {
      await client.connect();
      return await run(client);
    } catch (failure) {
      if (failure.public) throw failure;
      if (failure.authenticationFailed || /AUTHENTICATIONFAILED|invalid credentials/i.test(String(failure.serverResponseCode || failure.responseText || failure.message))) {
        throw error(401, 'Google rejected the saved connection. Use Connect Gmail to reconnect this mailbox through Google.');
      }
      throw error(502, 'Could not reach this Gmail mailbox. Check your connection and try again.');
    } finally {
      clearTimeout(deadline);
      client.close();
    }
  }

  async function mailbox(client, path, run) {
    const lock = await client.getMailboxLock(path, { readOnly: true });
    try {
      return await run();
    } finally {
      lock.release();
    }
  }

  function folderPath(boxes, folder) {
    if (folder === 'inbox' || folder === 'unread') return 'INBOX';
    const use = folder === 'sent' ? '\\Sent' : '\\All';
    return boxes.find(box => box.specialUse === use)?.path;
  }

  async function lookupReplies(client, sentPath, items) {
    const threads = [...new Set(items.map(item => item.threadId).filter(Boolean))];
    if (!threads.length || !sentPath) return { checked: false, sent: [] };
    try {
      return await mailbox(client, sentPath, async () => {
        const clauses = threads.map(threadId => ({ threadId }));
        const uids = await client.search(clauses.length === 1 ? clauses[0] : { or: clauses }, { uid: true });
        const sent = uids?.length ? await client.fetchAll(uids, { ...messageFields, headers: ['References'] }, { uid: true }) : [];
        sent.sort((left, right) => new Date(right.internalDate) - new Date(left.internalDate));
        return { checked: true, sent, validity: String(client.mailbox.uidValidity) };
      });
    } catch {
      return { checked: false, sent: [] };
    }
  }

  async function list(email, password, folder, search, page, limit) {
    return session(email, password, async client => {
      const boxes = await client.list();
      const path = folderPath(boxes, folder);
      const inbox = await client.status('INBOX', { unseen: true });
      if (!path) return { rows: [], next: null, unreadCount: inbox?.unseen ?? null };
      const result = await mailbox(client, path, async () => {
        const validity = String(client.mailbox.uidValidity);
        const [pageValidity, pageUid] = page.split('.');
        if (page && (pageValidity !== validity || !/^\d+$/.test(pageUid) || Number(pageUid) < 2)) {
          throw error(400, 'This inbox page expired. Click Refresh to start at the latest messages.');
        }
        const filter = [folder === 'unread' ? 'is:unread' : '', folder === 'archived' ? '-in:inbox -in:sent -in:drafts' : '', search].filter(Boolean).join(' ');
        const query = {
          ...(filter ? { gmraw: filter } : {}),
          ...(page ? { uid: '1:' + (Number(pageUid) - 1) } : {}),
          ...(!filter && !page ? { all: true } : {})
        };
        const uids = await client.search(query, { uid: true });
        const latest = (uids || []).sort((left, right) => right - left).slice(0, limit + 1);
        const visible = latest.slice(0, limit);
        const items = visible.length ? await client.fetchAll(visible, messageFields, { uid: true }) : [];
        items.sort((left, right) => new Date(right.internalDate) - new Date(left.internalDate));
        const next = latest.length > limit ? validity + '.' + visible.at(-1) : null;
        return { items, next, validity };
      });
      const replyLookup = folder === 'sent' ? null : await lookupReplies(client, folderPath(boxes, 'sent'), result.items);
      const rows = result.items.map(item => {
        const data = row(item, folder, result.validity);
        return { ...(replyLookup ? withReply(data, item, replyLookup) : data), account: email };
      });
      return { rows, next: result.next, unreadCount: inbox?.unseen ?? null };
    });
  }

  async function get(email, password, id, attachmentId) {
    const match = /^(inbox|unread|sent|archived)\.(\d+)\.(\d+)$/.exec(id);
    if (!match) throw error(400, 'Invalid Gmail message link.');
    const [, folder, validity, uid] = match;
    return session(email, password, async client => {
      const path = folderPath(await client.list(), folder);
      if (!path) throw error(404, 'Gmail message unavailable.');
      return mailbox(client, path, async () => {
        if (String(client.mailbox.uidValidity) !== validity) throw error(404, 'Gmail moved this message. Refresh the folder.');
        const item = await client.fetchOne(uid, { ...messageFields, size: true }, { uid: true });
        if (!item) throw error(404, 'Gmail message unavailable. Refresh the folder.');
        const data = row(item, folder, validity);
        if (item.size > maxMessageBytes) {
          if (attachmentId != null) throw error(400, 'Open this large attachment in Gmail.');
          return { ...data, body: 'This message is larger than 15 MB. Open it in Gmail to view the full content.', attachments: [] };
        }
        const result = await client.fetchOne(uid, { source: true }, { uid: true });
        if (!result?.source) throw error(404, 'Message content unavailable. Refresh the folder.');
        const parsed = await simpleParser(result.source, { skipHtmlToText: true, skipTextToHtml: true });
        if (attachmentId != null) {
          const attachment = /^\d+$/.test(attachmentId) && parsed.attachments[Number(attachmentId)];
          if (!attachment) throw error(404, 'Attachment not found.');
          return { name: attachment.filename || 'Attachment', bytes: attachment.content };
        }
        const body = parsed.text?.trim() || (parsed.html ? convert(parsed.html, { wordwrap: false, selectors: [{ selector: 'img', format: 'skip' }] }) : '');
        return { ...data, body: body || 'No text to display.', attachments: parsed.attachments.map((file, index) => ({ id: String(index), name: file.filename || 'Attachment ' + (index + 1) })) };
      });
    });
  }

  return {
    list,
    get
  };
}

module.exports = { createImap };
