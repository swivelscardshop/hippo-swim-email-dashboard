const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');

const sessionCookie = '__Host-hippo_session';
const loginCookie = '__Host-hippo_login';
const sessionDuration = 8 * 60 * 60 * 1000;
const loginDuration = 10 * 60 * 1000;
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };

function readCookie(req, name) {
  return req.get('Cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith(name + '='))?.slice(name.length + 1);
}

function installHostedAuth(app, { email, clientId, key, newGoogleIdentity, publicDirectory }) {
  const sessions = new Map();
  const sign = (purpose, value) => crypto.createHmac('sha256', key).update('Hippo Swim login: ' + purpose + ':').update(value).digest('base64url');

  function activeSession(req) {
    const token = readCookie(req, sessionCookie);
    return token && sessions.get(token) > Date.now() ? token : undefined;
  }

  function validState(value) {
    const match = typeof value === 'string' && /^(\d{13}\.[A-Za-z0-9_-]{24})\.([A-Za-z0-9_-]{43})$/.exec(value);
    if (!match) return false;
    const [, challenge, signature] = match;
    const age = Date.now() - Number(challenge.slice(0, 13));
    return age >= 0 && age <= loginDuration &&
      crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(sign('state', challenge)));
  }

  app.get('/style.css', (req, res) => res.sendFile(path.join(publicDirectory, 'style.css')));
  app.use('/brand', express.static(path.join(publicDirectory, 'brand'), { fallthrough: false }));
  app.get('/login', (req, res) => {
    if (activeSession(req)) return res.redirect(303, '/');
    return res.sendFile(path.join(__dirname, 'login.html'));
  });
  app.get('/login.js', (req, res) => res.sendFile(path.join(__dirname, 'login.js')));
  app.post('/login', (req, res) => {
    if (activeSession(req)) return res.redirect(303, '/');
    const challenge = Date.now() + '.' + crypto.randomBytes(18).toString('base64url');
    const state = challenge + '.' + sign('state', challenge);
    const verifier = sign('verifier', state);
    res.cookie(loginCookie, state, { ...cookieOptions, maxAge: loginDuration });
    return res.redirect(303, newGoogleIdentity().generateAuthUrl({
      scope: ['openid', 'email'], prompt: 'select_account', state, nonce: sign('nonce', state),
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'
    }));
  });

  app.get('/login/callback', async (req, res) => {
    const { state, code, error } = req.query;
    if (!validState(state) || state !== readCookie(req, loginCookie)) return res.redirect(303, '/login?status=expired');
    res.clearCookie(loginCookie, cookieOptions);
    if (error || typeof code !== 'string') return res.redirect(303, '/login?status=cancelled');
    try {
      const google = newGoogleIdentity();
      const { tokens } = await google.getToken({ code, codeVerifier: sign('verifier', state) });
      const ticket = await google.verifyIdToken({ idToken: tokens.id_token, audience: clientId });
      const identity = ticket.getPayload();
      const address = typeof identity?.email === 'string' ? identity.email.toLowerCase() : '';
      const googleManagedEmail = /@(gmail|googlemail)\.com$/.test(address) || Boolean(identity?.hd);
      if (!identity?.sub || identity.email_verified !== true || !googleManagedEmail || address !== email || identity.nonce !== sign('nonce', state)) {
        return res.redirect(303, '/login?status=account');
      }
      const now = Date.now();
      const oldSession = activeSession(req);
      if (oldSession) sessions.delete(oldSession);
      for (const [token, expires] of sessions) if (expires <= now) sessions.delete(token);
      if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
      const token = crypto.randomBytes(32).toString('base64url');
      sessions.set(token, now + sessionDuration);
      res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionDuration });
      return res.redirect(303, '/');
    } catch {
      return res.redirect(303, '/login?status=failed');
    }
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
