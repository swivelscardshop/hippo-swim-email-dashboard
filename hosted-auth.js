const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');

const sessionCookie = '__Host-hippo_session';
const sessionDuration = 8 * 60 * 60 * 1000;
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };

function readCookie(req, name) {
  return req.get('Cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith(name + '='))?.slice(name.length + 1);
}

function installHostedAuth(app, { password, publicDirectory }) {
  const hash = value => crypto.createHash('sha256').update(value).digest();
  const expected = hash(password);
  const sessions = new Map();
  let failures = 0;
  let resetAt = 0;

  function activeSession(req) {
    const token = readCookie(req, sessionCookie);
    return token && sessions.get(token) > Date.now() ? token : undefined;
  }

  app.get('/style.css', (req, res) => res.sendFile(path.join(publicDirectory, 'style.css')));
  app.use('/brand', express.static(path.join(publicDirectory, 'brand'), { fallthrough: false }));
  app.get('/login', (req, res) => {
    if (activeSession(req)) return res.redirect(303, '/');
    return res.sendFile(path.join(__dirname, 'login.html'));
  });
  app.get('/login.js', (req, res) => res.sendFile(path.join(__dirname, 'login.js')));
  app.post('/login', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
    if (activeSession(req)) return res.redirect(303, '/');
    const now = Date.now();
    if (now >= resetAt) {
      resetAt = now + 60000;
      failures = 0;
    }
    if (failures >= 15) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((resetAt - now) / 1000))));
      return res.status(429).send('Too many sign-in attempts. Wait one minute and try again.');
    }
    const submitted = req.body?.password;
    if (typeof submitted !== 'string' || !crypto.timingSafeEqual(hash(submitted), expected)) {
      failures++;
      return res.redirect(303, '/login?invalid=1');
    }
    failures = 0;
    for (const [token, expires] of sessions) if (expires <= now) sessions.delete(token);
    if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(token, now + sessionDuration);
    res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionDuration });
    return res.redirect(303, '/');
  });

  app.use((req, res, next) => {
    if (activeSession(req)) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Your dashboard session expired.', signIn: true });
    return res.redirect(303, '/login');
  });
  app.post('/logout', (req, res) => {
    sessions.delete(readCookie(req, sessionCookie));
    res.clearCookie(sessionCookie, cookieOptions);
    res.redirect(303, '/login');
  });
}

module.exports = { installHostedAuth, readCookie, sessionCookie };
