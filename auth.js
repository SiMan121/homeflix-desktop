'use strict';
/*
 * Accounts and login for HomeFlix remote access. No outside packages.
 *  - passwords are stored only as scrypt hashes (users.json)
 *  - a login gives a random token; only a hash of the token is stored (sessions.json), so a stolen file is useless
 *  - too many wrong passwords from one address locks that address for a while
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY = 86400000;
const SESSION_MS = 120 * DAY; // slides forward every time the phone is used

module.exports = function createAuth(dataDir, localKey) {
  const USERS = path.join(dataDir, 'users.json');
  const SESS = path.join(dataDir, 'sessions.json');
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const writeJSON = (f, v) => { try { fs.writeFileSync(f, JSON.stringify(v, null, 2), { mode: 0o600 }); } catch { /* ignore */ } };

  let users = readJSON(USERS, []);
  let sessions = readJSON(SESS, {});
  let sessTimer = null;
  const saveUsers = () => writeJSON(USERS, users);
  const saveSessions = () => { clearTimeout(sessTimer); sessTimer = setTimeout(() => writeJSON(SESS, sessions), 2000); };

  const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? rej(e) : res(k))));
  const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

  const PERM_KEYS = ['movies', 'tv', 'music', 'videos', 'photos', 'download'];
  const allPerms = () => Object.fromEntries(PERM_KEYS.map((k) => [k, true]));
  // Old users.json has no perms: everything is allowed. Admins are always allowed everything.
  const permsOf = (u) => {
    const out = allPerms();
    if (u && !u.admin && u.perms && typeof u.perms === 'object') for (const k of PERM_KEYS) if (u.perms[k] === false) out[k] = false;
    return out;
  };
  const cleanPerms = (p) => {
    const out = allPerms();
    if (p && typeof p === 'object') for (const k of PERM_KEYS) if (typeof p[k] === 'boolean') out[k] = p[k];
    return out;
  };
  /** One question everywhere: may this requester see this kind of thing? cat = movies|tv|music|videos|photos|download */
  const allowed = (hf, cat) => !!hf && (hf.admin || !hf.perms || hf.perms[cat] !== false);
  const enabledAdmins = () => users.filter((x) => x.admin && !x.disabled);
  const view = (u) => {
    const o = { name: u.name, admin: !!u.admin, disabled: !!u.disabled, perms: permsOf(u) };
    if (u.lastSeen) o.lastSeen = u.lastSeen;
    return o;
  };

  const validName = (n) => typeof n === 'string' && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/.test(n);
  const find = (n) => users.find((u) => u.name.toLowerCase() === String(n || '').toLowerCase());

  async function addUser(name, password, admin, perms) {
    name = String(name || '').trim();
    if (!validName(name)) throw new Error('Use 1 to 32 letters, numbers, spaces, dots or dashes for the name.');
    if (typeof password !== 'string' || password.length < 8) throw new Error('The password needs at least 8 characters.');
    if (find(name)) throw new Error('That name is already taken.');
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = (await scrypt(password, salt)).toString('hex');
    users.push({ name, salt, hash, admin: !!admin || users.length === 0, perms: cleanPerms(perms), disabled: false, created: Date.now() });
    saveUsers();
    return name;
  }
  async function setPassword(name, password) {
    const u = find(name);
    if (!u) throw new Error('No such user.');
    if (typeof password !== 'string' || password.length < 8) throw new Error('The password needs at least 8 characters.');
    u.salt = crypto.randomBytes(16).toString('hex');
    u.hash = (await scrypt(password, u.salt)).toString('hex');
    saveUsers();
    dropSessions(u.name);
  }
  function removeUser(name) {
    const u = find(name);
    if (!u) return;
    users = users.filter((x) => x !== u);
    if (users.length && !users.some((x) => x.admin)) users[0].admin = true;
    saveUsers();
    dropSessions(u.name);
  }
  function setAdmin(name, admin) {
    const u = find(name);
    if (!u) return;
    u.admin = !!admin;
    if (!users.some((x) => x.admin) && users.length) users[0].admin = true;
    saveUsers();
  }
  /** Admin actions with the safety rules. actor = hf of the person asking ({user, local}). Returns the fresh list; throws Error with .code. */
  async function manage(actor, body) {
    const bad = (m, code = 400) => { const e = new Error(m); e.code = code; return e; };
    const act = body.action;
    if (act === 'add') {
      try { await addUser(body.name, body.password, !!body.admin, body.perms); } catch (e) { throw bad(e.message); }
      return users.map(view);
    }
    const u = find(body.name);
    if (!u) throw bad('No such user.', 404);
    const self = !!actor && !actor.local && actor.user && actor.user.toLowerCase() === u.name.toLowerCase();
    const lastAdmin = u.admin && !u.disabled && enabledAdmins().length <= 1;
    if (act === 'setperms') {
      if (!body.perms || typeof body.perms !== 'object') throw bad('Bad request');
      const cur = permsOf(u);
      u.perms = cleanPerms(Object.assign(cur, body.perms));
      saveUsers();
    } else if (act === 'setpassword') {
      try { await setPassword(u.name, body.password); } catch (e) { throw bad(e.message); }
    } else if (act === 'setadmin') {
      const want = !!body.admin;
      if (!want && u.admin) {
        if (self) throw bad('You cannot remove your own administrator access.');
        if (lastAdmin) throw bad('There must be at least one administrator who is turned on.');
      }
      u.admin = want;
      saveUsers();
    } else if (act === 'disable') {
      const want = body.disabled === undefined ? true : !!body.disabled;
      if (want) {
        if (self) throw bad('You cannot turn off your own account.');
        if (lastAdmin) throw bad('There must be at least one administrator who is turned on.');
      }
      u.disabled = want;
      saveUsers();
      if (want) dropSessions(u.name);
    } else if (act === 'delete') {
      if (self) throw bad('You cannot delete your own account.');
      if (lastAdmin) throw bad('There must be at least one administrator who is turned on.');
      users = users.filter((x) => x !== u);
      saveUsers();
      dropSessions(u.name);
    } else throw bad('Bad request');
    return users.map(view);
  }
  function dropSessions(name) {
    for (const [k, s] of Object.entries(sessions)) if (s.user.toLowerCase() === name.toLowerCase()) delete sessions[k];
    saveSessions();
  }

  /* ---- wrong-password lockout, per address ---- */
  const fails = new Map(); // ip -> { n, until }
  function lockedFor(ip) {
    const f = fails.get(ip);
    if (!f || !f.until) return 0;
    if (f.until <= Date.now()) { fails.delete(ip); return 0; }
    return Math.ceil((f.until - Date.now()) / 60000);
  }
  function noteFail(ip) {
    const f = fails.get(ip) || { n: 0, until: 0 };
    f.n++;
    if (f.n >= 6) f.until = Date.now() + 15 * 60000;
    fails.set(ip, f);
  }

  async function login(name, password, ip) {
    const wait = lockedFor(ip);
    if (wait) return { error: `Too many tries. Wait ${wait} minute${wait > 1 ? 's' : ''}.`, code: 429 };
    const u = find(name);
    let ok = false;
    // do the same work whether or not the name exists, so timing does not reveal which names are real
    const salt = u ? u.salt : '00'.repeat(16);
    try {
      const h = (await scrypt(String(password || ''), salt)).toString('hex');
      ok = !!u && safeEq(h, u.hash);
    } catch { ok = false; }
    if (!ok) { noteFail(ip); return { error: 'Wrong name or password', code: 401 }; }
    fails.delete(ip);
    if (u.disabled) return { error: 'This account has been turned off. Ask the person who runs HomeFlix.', code: 403 };
    const token = crypto.randomBytes(32).toString('hex');
    sessions[sha(token)] = { user: u.name, created: Date.now(), last: Date.now() };
    saveSessions();
    u.lastSeen = Date.now();
    saveUsers();
    return { token, user: u.name, admin: !!u.admin };
  }
  function logout(token) { if (token) { delete sessions[sha(token)]; saveSessions(); } }

  function tokenOf(req, url) {
    const h = req.headers.authorization || '';
    if (/^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, '').trim();
    const q = url && url.searchParams.get('token');
    if (q) return q;
    const c = /(?:^|;\s*)hf=([a-f0-9]{64})/.exec(req.headers.cookie || '');
    return c ? c[1] : null;
  }

  /** Who is asking? { user, admin, local, token } or null. `trustLoopback`: allowed only while remote access is off. */
  function who(req, url, trustLoopback) {
    const k = req.headers['x-homeflix-local'];
    if (localKey && k && safeEq(k, localKey)) return { user: localUser(), admin: true, local: true, perms: allPerms() };
    const token = tokenOf(req, url);
    if (token) {
      const key = sha(token);
      const s = sessions[key];
      const u = s && find(s.user);
      if (s && u && !u.disabled && Date.now() - s.last < SESSION_MS) {
        if (Date.now() - s.last > DAY / 2) { s.last = Date.now(); saveSessions(); }
        if (!u.lastSeen || Date.now() - u.lastSeen > 60000) { u.lastSeen = Date.now(); saveUsers(); } // at most once a minute
        return { user: u.name, admin: !!u.admin, local: false, token, perms: permsOf(u) };
      }
    }
    if (trustLoopback) {
      const a = req.socket.remoteAddress || '';
      const direct = a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
      const proxied = req.headers['x-forwarded-for'] || req.headers.forwarded || req.headers['tailscale-user-login'];
      if (direct && !proxied) return { user: localUser(), admin: true, local: true, perms: allPerms() };
    }
    return null;
  }

  // The window on the computer itself acts as the first administrator, so "Continue Watching" is shared with that person's phone.
  function localUser() { const a = users.find((u) => u.admin) || users[0]; return a ? a.name : '_'; }

  return {
    addUser, setPassword, removeUser, setAdmin, manage, allowed, allPerms, PERM_KEYS, login, logout, who, tokenOf, localUser,
    list: () => users.map(view),
    count: () => users.length,
    sessionCookie: (token, maxAge = SESSION_MS / 1000) => `hf=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAge)}`,
    // Behind a proxy on this same computer (Tailscale Funnel) every visitor would look like 127.0.0.1, so one person's wrong
    // passwords would lock everybody out. Trust X-Forwarded-For only when the connection really comes from this computer.
    clientIp: (req) => {
      const a = req.socket.remoteAddress || '?';
      if (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') {
        const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
        if (f && f.length < 64) return f;
      }
      return a;
    },
  };
};
