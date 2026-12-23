// One serverless function for every sign-in route. vercel.json rewrites the public paths to this file,
// so the URLs the app and the GitHub OAuth app use do not change:
//   POST /api/auth/send-code     email a 6-digit sign-in code
//   POST /api/auth/verify        exchange the code for a session token
//   POST /api/auth/signout       end the session
//   GET  /api/auth/github        start GitHub sign-in
//   GET  /api/auth/github/callback   GitHub returns here
// The route is taken from ?action=. Merging these into one function keeps the project within the
// serverless function limit of the hosting plan.

import crypto from 'node:crypto';
import * as store from '../lib/store.js';
import { normEmail, validEmail, codeHash, sameText, newToken, sha256, newCode, sendCodeEmail } from '../lib/auth.js';
import { sign, verify, issueSession, appUrl, readCookie, redirect } from '../lib/github-session.js';

/* ---------- Email code sign-in ---------- */

async function sendCode(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const email = normEmail(req.body?.email);
  if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  try {
    if (await store.get('otp-wait:' + email)) return res.status(429).json({ error: 'Wait a minute before asking for another code.' });
    const sent = await store.incr('otp-sent:' + email);
    if (sent === 1) await store.expire('otp-sent:' + email, 3600);
    if (sent > 6) return res.status(429).json({ error: 'Too many codes requested for this email. Try again in an hour.' });
    const code = newCode();
    await sendCodeEmail(email, code);
    await store.set('otp:' + email, JSON.stringify({ hash: codeHash(email, code), tries: 0 }), 600);
    await store.set('otp-wait:' + email, '1', 60);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Could not send the code.' });
  }
}

async function verifyCode(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const email = normEmail(req.body?.email);
  const code = String(req.body?.code || '').trim();
  if (!validEmail(email) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Enter your email and the 6-digit code.' });
  try {
    const raw = await store.get('otp:' + email);
    if (!raw) return res.status(400).json({ error: 'That code has expired or was never sent. Request a new one.' });
    const record = JSON.parse(raw);
    if (record.tries >= 5) {
      await store.del('otp:' + email);
      return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });
    }
    if (!sameText(record.hash, codeHash(email, code))) {
      record.tries += 1;
      await store.set('otp:' + email, JSON.stringify(record), 600);
      return res.status(400).json({ error: 'That code is not right. Check the email and try again.' });
    }
    await store.del('otp:' + email);
    const token = newToken();
    await store.set('session:' + sha256(token), email, 60 * 60 * 24 * 30);
    return res.json({ token, email });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Could not verify the code.' });
  }
}

async function signout(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (/^[a-f0-9]{64}$/.test(token)) await store.del('session:' + sha256(token)).catch(() => {});
  return res.json({ ok: true });
}

/* ---------- GitHub sign-in ---------- */

function safeReturn(raw, base) {
  if (!raw) return base + '/';
  try {
    const u = new URL(raw, base);
    return u.origin === new URL(base).origin ? u.href : base + '/';
  } catch { return base + '/'; }
}

// Starts GitHub sign-in: sets a one-time state cookie and redirects to GitHub.
function githubStart(req, res) {
  const clientId = process.env.GITHUB_CLIENT_ID;
  if (!clientId) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: 'GitHub sign-in is not configured yet.' }));
  }
  const base = appUrl(req);
  const u = new URL(req.url, base);
  const mode = u.searchParams.get('mode') === 'signup' ? 'signup' : 'signin';
  const nonce = crypto.randomBytes(16).toString('hex');
  const state = sign({ typ: 'gh-state', n: nonce, m: mode, r: safeReturn(u.searchParams.get('return'), base), t: Date.now() });
  res.setHeader('Set-Cookie', `volt_gh_state=${nonce}; Path=/api/auth/github; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${base}/api/auth/github/callback`,
    scope: 'read:user user:email',
    state,
    allow_signup: 'true'
  });
  redirect(res, `https://github.com/login/oauth/authorize?${q}`);
}

// GitHub returns here. Checks the state, exchanges the code for a token, reads the verified primary email,
// then returns the browser to the app with the session in the URL fragment.
async function githubCallback(req, res) {
  const base = appUrl(req);
  const u = new URL(req.url, base);
  const fail = msg => redirect(res, `${base}/#volt-auth-error=${encodeURIComponent(msg)}`);

  // The state cookie is single-use: clear it whatever happens next.
  res.setHeader('Set-Cookie', 'volt_gh_state=; Path=/api/auth/github; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
  if (u.searchParams.get('error')) return fail('GitHub sign-in was cancelled.');

  const code = u.searchParams.get('code');
  const state = verify(u.searchParams.get('state') || '');
  const cookieNonce = readCookie(req, 'volt_gh_state');
  if (!code || !state || state.typ !== 'gh-state' || !cookieNonce || cookieNonce !== state.n || Date.now() - state.t > 10 * 60 * 1000) {
    return fail('Sign-in expired. Please try again.');
  }

  let accessToken = null;
  try {
    const tr = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: `${base}/api/auth/github/callback`
      })
    });
    accessToken = (await tr.json()).access_token || null;
  } catch { accessToken = null; }
  if (!accessToken) return fail('GitHub did not return a sign-in token. Please try again.');

  const gh = { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'volt-app' };
  const [user, emails] = await Promise.all([
    fetch('https://api.github.com/user', { headers: gh }).then(r => (r.ok ? r.json() : null)).catch(() => null),
    fetch('https://api.github.com/user/emails', { headers: gh }).then(r => (r.ok ? r.json() : [])).catch(() => [])
  ]);
  const list = Array.isArray(emails) ? emails : [];
  const primary = list.find(e => e.primary && e.verified) || list.find(e => e.verified);
  if (!user || !primary) return fail('Your GitHub account needs a verified email address. Add one on GitHub, then try again.');

  const email = String(primary.email).toLowerCase();
  const name = String(user.name || user.login || '').slice(0, 60);
  const session = issueSession(email);
  const frag = new URLSearchParams({ 'volt-auth': session, 'volt-email': email, 'volt-name': name });
  redirect(res, `${state.r}#${frag.toString()}`);
}

/* ---------- Route ---------- */

export default async function handler(req, res) {
  const action = new URL(req.url, 'http://localhost').searchParams.get('action') || '';
  switch (action) {
    case 'send-code': return sendCode(req, res);
    case 'verify': return verifyCode(req, res);
    case 'signout': return signout(req, res);
    case 'github': return githubStart(req, res);
    case 'github-callback': return githubCallback(req, res);
    default: return res.status(404).json({ error: 'Unknown sign-in route.' });
  }
}
