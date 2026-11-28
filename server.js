const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const { Client, GatewayIntentBits, ChannelType, PermissionFlagsBits, MessageFlags } = require('discord.js');

// ---------- config ----------
const cfgPath = path.join(__dirname, 'config.json');
if (!fs.existsSync(cfgPath)) { console.error('config.json לא נמצא'); process.exit(1); }
const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const panel = Object.assign({ username: 'admin', password: '', host: '127.0.0.1', port: 3000, secureCookie: false, trustProxy: false }, config.panel);

function fail(msg) { console.error('✖ ' + msg); process.exit(1); }
if (!config.botToken || config.botToken.startsWith('PUT_')) fail('הכנס טוקן של הבוט ב-config.json (botToken)');
if (!/^\d{17,20}$/.test(String(config.guildId))) fail('הכנס guildId תקין ב-config.json');
if (!panel.password || panel.password === 'change-me-now') fail('שנה את הסיסמה של הפאנל ב-config.json (panel.password)');

// ---------- local data (warnings, temp bans, notes) ----------
const dataPath = path.join(__dirname, 'data.json');
let data = { warnings: [], tempBans: [], notes: {}, users: [] };
try { data = Object.assign(data, JSON.parse(fs.readFileSync(dataPath, 'utf8'))); } catch {}
if (typeof data.notes === 'string') data.notes = data.notes ? { owner: data.notes } : {}; // old single-notepad format
if (!Array.isArray(data.users)) data.users = [];
function save() {
  const tmp = dataPath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, dataPath);
}

// ---------- discord ----------
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildModeration],
});
client.once('ready', async () => {
  console.log(`✔ הבוט מחובר כ-${client.user.tag}`);
  try {
    const g = await getGuild();
    await g.commands.create({ name: 'resetpassword', description: 'איפוס סיסמה לפאנל הניהול (רק למי שמקושר בפאנל)' });
    console.log('✔ הפקודה /resetpassword רשומה בשרת');
  } catch (e) { console.error('רישום הפקודה /resetpassword נכשל:', e.message); }
  sweepTempBans().catch(console.error);
  setInterval(() => sweepTempBans().catch(console.error), 30 * 1000);
});
client.login(config.botToken).catch((e) => fail('התחברות הבוט נכשלה: ' + e.message));

async function getGuild() {
  return client.guilds.cache.get(String(config.guildId)) || (await client.guilds.fetch(String(config.guildId)));
}

// ---------- helpers ----------
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const isId = (v) => /^\d{17,20}$/.test(String(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (v, max) => String(v || '').trim().slice(0, max);
const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    res.status(500).json({ error: 'שגיאה בביצוע הפעולה: ' + (e.message || 'לא ידועה') });
  });

function fmtDuration(ms) {
  const min = Math.round(ms / 60000);
  if (min >= 1440 && min % 1440 === 0) { const d = min / 1440; return d === 1 ? 'יום' : `${d} ימים`; }
  if (min >= 60 && min % 60 === 0) { const h = min / 60; return h === 1 ? 'שעה' : `${h} שעות`; }
  if (min >= 60) return `${Math.floor(min / 60)} שעות ו-${min % 60} דקות`;
  return min === 1 ? 'דקה' : `${min} דקות`;
}

// send a DM; returns true/false (false = user has DMs closed / not reachable)
async function safeDM(target, text) {
  try { await target.send(text); return true; } catch { return false; }
}
async function dmById(userId, text) {
  try { const u = await client.users.fetch(userId); return await safeDM(u, text); } catch { return false; }
}

// ---------- panel users & permissions ----------
const ALL_PERMS = ['view', 'warn', 'kick', 'ban', 'unban', 'send', 'dm', 'dmAll', 'roles', 'notes', 'shop', 'points', 'codes'];
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64);
function makePw(pw) {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('hex'), hash: hashPw(pw, salt).toString('hex') };
}
function checkPw(rec, pw) {
  const h = hashPw(pw, Buffer.from(rec.salt, 'hex'));
  const a = Buffer.from(rec.hash, 'hex');
  return a.length === h.length && crypto.timingSafeEqual(a, h);
}
const DUMMY_PW = { salt: '00'.repeat(16), hash: '00'.repeat(64) }; // keeps timing similar for unknown usernames
const cleanPerms = (p) => ALL_PERMS.filter((x) => Array.isArray(p) && p.includes(x));

// ---------- /resetpassword (forgot-password via the bot) ----------
const PW_ALPHA = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
const genPassword = () => Array.from({ length: 12 }, () => PW_ALPHA[crypto.randomInt(PW_ALPHA.length)]).join('');
const resetCooldown = new Map();
client.on('interactionCreate', async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== 'resetpassword') return;
  const say = (content) => i.reply({ content, flags: MessageFlags.Ephemeral }); // ephemeral: only the sender sees it
  try {
    if (i.guildId !== String(config.guildId)) return await say('הפקודה הזו עובדת רק בשרת המקושר לפאנל.');
    const u = data.users.find((x) => x.discordId === i.user.id);
    if (!u) return await say('אין משתמש בפאנל שמקושר למזהה הדיסקורד שלך. פנה למנהל.');
    if (Date.now() - (resetCooldown.get(u.id) || 0) < 60 * 1000) return await say('כבר איפסת סיסמה לפני רגע. נסה שוב בעוד דקה.');
    const pw = genPassword();
    Object.assign(u, makePw(pw));
    u.pwv = (u.pwv || 0) + 1; // logs out any open session of this user
    save();
    resetCooldown.set(u.id, Date.now());
    console.log(`סיסמת הפאנל של "${u.username}" אופסה דרך הבוט (${i.user.tag})`);
    await say(`🔑 הסיסמה שלך לפאנל אופסה.\nשם משתמש: **${u.username}**\nסיסמה חדשה: ||${pw}||\nאחרי הכניסה מומלץ להחליף אותה בכפתור "החלפת סיסמה".`);
  } catch (e) { console.error('resetpassword נכשל', e); }
});

// ---------- temp-ban scheduler ----------
async function sweepTempBans() {
  const now = Date.now();
  const due = data.tempBans.filter((t) => t.until <= now);
  if (!due.length) return;
  const g = await getGuild();
  for (const t of due) {
    try {
      await g.bans.remove(t.userId, 'תם זמן החסימה');
    } catch (e) {
      if (e.code !== 10026) { console.error('unban נכשל', t.userId, e.message); continue; } // 10026 = already unbanned
    }
    data.tempBans = data.tempBans.filter((x) => x.userId !== t.userId);
    console.log('החסימה הסתיימה עבור', t.userId);
  }
  save();
}

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
if (panel.trustProxy) app.set('trust proxy', 1); // behind nginx/Cloudflare/Railway: real client IP + secure cookies over HTTPS
app.use(express.json({ limit: '200kb' }));
app.use(
  session({
    name: 'panel.sid',
    secret: crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'strict', secure: panel.secureCookie === true, maxAge: 1000 * 60 * 60 * 8 },
  })
);
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.path.startsWith('/api') || req.path === '/panel.html') res.setHeader('X-Robots-Tag', 'noindex, nofollow'); // the landing page is public, the panel stays out of Google
  next();
});
app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /panel.html\nDisallow: /api/\n'));
app.use(express.static(path.join(__dirname, 'public')));

// ----- auth -----
const attempts = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip;
  const rec = attempts.get(ip) || { n: 0, until: 0 };
  if (rec.until > Date.now()) return res.status(429).json({ error: 'יותר מדי ניסיונות. נסה שוב בעוד כמה דקות.' });
  const un = String((req.body || {}).username || '');
  const pw = String((req.body || {}).password || '');
  let who = null;
  if (safeEqual(un, panel.username) & safeEqual(pw, panel.password)) {
    who = { owner: true, name: panel.username };
  } else {
    const u = data.users.find((x) => x.username.toLowerCase() === un.toLowerCase());
    const good = checkPw(u || DUMMY_PW, pw);
    if (u && good) who = { owner: false, name: u.username, uid: u.id, pv: u.pwv || 0 };
  }
  if (!who) {
    rec.n += 1;
    if (rec.n >= 5) { rec.until = Date.now() + 10 * 60 * 1000; rec.n = 0; }
    attempts.set(ip, rec);
    return res.status(401).json({ error: 'שם משתמש או סיסמה שגויים' });
  }
  attempts.delete(ip);
  req.session.regenerate(() => {
    Object.assign(req.session, { user: who.name, owner: who.owner, uid: who.uid, pv: who.pv });
    res.json({ ok: true });
  });
});
app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

// permissions are re-read on every request, so edits/deletions apply immediately
app.use('/api', (req, res, next) => {
  const s = req.session;
  if (!s.user) return res.status(401).json({ error: 'לא מחובר' });
  if (s.owner) { req.isOwner = true; req.perms = new Set(ALL_PERMS); return next(); }
  const u = data.users.find((x) => x.id === s.uid);
  if (!u) return s.destroy(() => res.status(401).json({ error: 'המשתמש הוסר מהפאנל' }));
  if ((u.pwv || 0) !== s.pv) return s.destroy(() => res.status(401).json({ error: 'הסיסמה שלך שונתה. התחבר מחדש.' }));
  req.isOwner = false;
  req.perms = new Set(u.permissions);
  next();
});
const deny = (res) => res.status(403).json({ error: 'אין לך הרשאה לפעולה הזו' });
const need = (...p) => (req, res, next) => (p.every((x) => req.perms.has(x)) ? next() : deny(res));
const needAny = (...p) => (req, res, next) => (p.some((x) => req.perms.has(x)) ? next() : deny(res));
const ownerOnly = (req, res, next) => (req.isOwner ? next() : deny(res));

app.get('/api/me', (req, res) => res.json({ user: req.session.user, owner: req.isOwner, permissions: [...req.perms], currency: (data.eco && data.eco.currency) || 'נקודות' }));

// ----- guild / members -----
app.get('/api/guild', wrap(async (req, res) => {
  const g = await getGuild();
  res.json({ name: g.name, icon: g.iconURL({ size: 128 }), memberCount: g.memberCount });
}));

app.get('/api/members', need('view'), wrap(async (req, res) => {
  const g = await getGuild();
  const q = clean(req.query.q, 50);
  const list = await g.members.fetch(q ? { query: q, limit: 50 } : { limit: 100 });
  const members = [...list.values()].map((m) => ({
    id: m.id,
    username: m.user.username,
    displayName: m.displayName,
    avatar: m.displayAvatarURL({ size: 64 }),
    bot: m.user.bot,
    joinedAt: m.joinedTimestamp,
    topRole: m.roles.highest && m.roles.highest.id !== g.id ? m.roles.highest.name : null,
    warnings: data.warnings.filter((w) => w.userId === m.id).length,
    points: ((data.eco && data.eco.users[m.id]) || {}).bal || 0,
    kickable: m.kickable,
    bannable: m.bannable,
  }));
  members.sort((a, b) => a.displayName.localeCompare(b.displayName));
  res.json({ members });
}));

// ----- kick -----
app.post('/api/kick', need('kick'), wrap(async (req, res) => {
  const { userId, reason, notify } = req.body || {};
  if (!isId(userId)) return res.status(400).json({ error: 'מזהה משתמש לא תקין' });
  const why = clean(reason, 400) || 'ללא סיבה';
  const g = await getGuild();
  const member = await g.members.fetch(userId).catch(() => null);
  if (!member) return res.status(404).json({ error: 'המשתמש לא נמצא בשרת' });
  if (!member.kickable) return res.status(403).json({ error: 'לבוט אין הרשאה להרחיק משתמש זה (בדוק את הרול של הבוט)' });
  const dmSent = notify ? await safeDM(member.user, `👢 הורחקת מהשרת **${g.name}**.\nסיבה: ${why}`) : false;
  await member.kick(`${why} | פאנל: ${req.session.user}`);
  res.json({ ok: true, dmSent });
}));

// ----- ban (permanent or temporary) -----
app.post('/api/ban', need('ban'), wrap(async (req, res) => {
  const { userId, reason, deleteDays, durationMs, notify } = req.body || {};
  if (!isId(userId)) return res.status(400).json({ error: 'מזהה משתמש לא תקין' });
  const why = clean(reason, 400) || 'ללא סיבה';
  const days = Math.min(7, Math.max(0, parseInt(deleteDays, 10) || 0));
  let dur = Math.floor(Number(durationMs) || 0);
  if (dur < 0) dur = 0;
  if (dur > 0 && (dur < 60 * 1000 || dur > 365 * 86400 * 1000)) return res.status(400).json({ error: 'משך חסימה חייב להיות בין דקה לשנה' });

  const g = await getGuild();
  const member = await g.members.fetch(userId).catch(() => null);
  if (member && !member.bannable) return res.status(403).json({ error: 'לבוט אין הרשאה לחסום משתמש זה (בדוק את הרול של הבוט)' });

  // DM first: after the ban the bot can no longer reach the user
  let dmSent = false;
  if (notify) {
    const until = dur ? Math.floor((Date.now() + dur) / 1000) : null;
    const when = dur ? `למשך ${fmtDuration(dur)} (עד <t:${until}:F>)` : 'לצמיתות';
    dmSent = await dmById(userId, `🔨 נחסמת מהשרת **${g.name}** ${when}.\nסיבה: ${why}`);
  }

  await g.members.ban(userId, { reason: `${why} | פאנל: ${req.session.user}`, deleteMessageSeconds: days * 86400 });

  data.tempBans = data.tempBans.filter((t) => t.userId !== userId);
  if (dur) data.tempBans.push({ userId, until: Date.now() + dur });
  save();
  res.json({ ok: true, dmSent });
}));

app.get('/api/bans', need('view'), wrap(async (req, res) => {
  const g = await getGuild();
  const bans = await g.bans.fetch({ limit: 200 });
  res.json({
    bans: [...bans.values()].map((b) => ({
      id: b.user.id,
      username: b.user.username,
      avatar: b.user.displayAvatarURL({ size: 64 }),
      reason: b.reason || null,
      until: (data.tempBans.find((t) => t.userId === b.user.id) || {}).until || null,
    })),
  });
}));

app.post('/api/unban', need('unban'), wrap(async (req, res) => {
  const { userId } = req.body || {};
  if (!isId(userId)) return res.status(400).json({ error: 'מזהה משתמש לא תקין' });
  const g = await getGuild();
  await g.bans.remove(userId, `בוטל דרך הפאנל: ${req.session.user}`);
  data.tempBans = data.tempBans.filter((t) => t.userId !== userId);
  save();
  res.json({ ok: true });
}));

// ----- warnings -----
app.get('/api/warnings', need('view'), (req, res) => res.json({ warnings: [...data.warnings].sort((a, b) => b.at - a.at) }));

app.post('/api/warn', need('warn'), wrap(async (req, res) => {
  const { userId, reason, notify } = req.body || {};
  if (!isId(userId)) return res.status(400).json({ error: 'מזהה משתמש לא תקין' });
  const why = clean(reason, 400);
  if (!why) return res.status(400).json({ error: 'חובה לכתוב סיבה לאזהרה' });
  const user = await client.users.fetch(userId).catch(() => null);
  if (!user) return res.status(404).json({ error: 'משתמש לא נמצא' });
  const g = await getGuild();
  data.warnings.push({
    id: crypto.randomBytes(6).toString('hex'),
    userId, username: user.username, avatar: user.displayAvatarURL({ size: 64 }),
    reason: why, by: req.session.user, at: Date.now(),
  });
  save();
  const total = data.warnings.filter((w) => w.userId === userId).length;
  const dmSent = notify ? await safeDM(user, `⚠️ קיבלת אזהרה בשרת **${g.name}**.\nסיבה: ${why}\nסך האזהרות שלך: ${total}`) : false;
  res.json({ ok: true, total, dmSent });
}));

app.post('/api/warnings/remove', need('warn'), (req, res) => {
  const { id } = req.body || {};
  data.warnings = data.warnings.filter((w) => w.id !== id);
  save();
  res.json({ ok: true });
});

// ----- channel messages -----
app.get('/api/channels', needAny('send', 'points', 'shop'), wrap(async (req, res) => {
  const g = await getGuild();
  const chans = await g.channels.fetch();
  const me = g.members.me || (await g.members.fetchMe());
  const out = [...chans.values()]
    .filter((c) => c && [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(c.type))
    .filter((c) => c.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]))
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((c) => ({ id: c.id, name: c.name, category: c.parent ? c.parent.name : null }));
  res.json({ channels: out });
}));

app.post('/api/send', need('send'), wrap(async (req, res) => {
  const { channelId, content, allowEveryone } = req.body || {};
  if (!isId(channelId)) return res.status(400).json({ error: 'בחר חדר' });
  const text = clean(content, 2000);
  if (!text) return res.status(400).json({ error: 'ההודעה ריקה' });
  const g = await getGuild();
  const ch = await g.channels.fetch(channelId).catch(() => null);
  if (!ch || !ch.isTextBased()) return res.status(404).json({ error: 'החדר לא נמצא' });
  await ch.send({ content: text, allowedMentions: { parse: allowEveryone ? ['users', 'roles', 'everyone'] : ['users', 'roles'] } });
  res.json({ ok: true });
}));

// ----- direct messages (one user / everyone / role) -----
let dmJob = null;
app.post('/api/dm', needAny('dm', 'dmAll'), wrap(async (req, res) => {
  const { target, roleId, userId, content } = req.body || {};
  const text = clean(content, 2000);
  if (!text) return res.status(400).json({ error: 'ההודעה ריקה' });

  if (target === 'user') {
    if (!req.perms.has('dm')) return deny(res);
    if (!isId(userId)) return res.status(400).json({ error: 'מזהה משתמש לא תקין' });
    const ok = await dmById(userId, text);
    return res.json({ ok, sent: ok ? 1 : 0, failed: ok ? 0 : 1 });
  }
  if (target !== 'all' && target !== 'role') return res.status(400).json({ error: 'יעד לא תקין' });
  if (!req.perms.has('dmAll')) return deny(res);
  if (dmJob && !dmJob.done) return res.status(409).json({ error: 'כבר רצה שליחה המונית. המתן שתסתיים.' });

  const g = await getGuild();
  await g.members.fetch();
  let members = [...g.members.cache.values()].filter((m) => !m.user.bot);
  if (target === 'role') {
    if (!isId(roleId)) return res.status(400).json({ error: 'בחר רול' });
    members = members.filter((m) => m.roles.cache.has(roleId));
  }
  if (!members.length) return res.status(400).json({ error: 'אין נמענים' });

  const job = { total: members.length, sent: 0, failed: 0, done: false };
  dmJob = job;
  res.json({ ok: true, total: job.total });

  // throttled in the background (1.5s between messages) to avoid Discord rate limits
  (async () => {
    for (const m of members) {
      (await safeDM(m.user, text)) ? job.sent++ : job.failed++;
      await sleep(1500);
    }
    job.done = true;
  })();
}));
app.get('/api/dm/status', need('dmAll'), (req, res) => res.json({ job: dmJob }));

// ----- roles -----
const PERMS = {
  ManageMessages: PermissionFlagsBits.ManageMessages,
  ModerateMembers: PermissionFlagsBits.ModerateMembers,
  KickMembers: PermissionFlagsBits.KickMembers,
  BanMembers: PermissionFlagsBits.BanMembers,
  ManageNicknames: PermissionFlagsBits.ManageNicknames,
  MentionEveryone: PermissionFlagsBits.MentionEveryone,
};

app.get('/api/roles', needAny('roles', 'dmAll', 'shop'), wrap(async (req, res) => {
  const g = await getGuild();
  const roles = await g.roles.fetch();
  const out = [...roles.values()]
    .filter((r) => r.id !== g.id)
    .sort((a, b) => b.position - a.position)
    .map((r) => ({ id: r.id, name: r.name, color: r.color ? r.hexColor : null, managed: r.managed, editable: r.editable }));
  res.json({ roles: out });
}));

app.post('/api/roles', need('roles'), wrap(async (req, res) => {
  const { name, color, hoist, mentionable, permissions } = req.body || {};
  const nm = clean(name, 100);
  if (!nm) return res.status(400).json({ error: 'חובה לתת שם לרול' });
  if (!/^#[0-9a-fA-F]{6}$/.test(color || '')) return res.status(400).json({ error: 'צבע לא תקין' });
  const perms = (Array.isArray(permissions) ? permissions : []).filter((p) => PERMS[p]).map((p) => PERMS[p]);
  const g = await getGuild();
  const role = await g.roles.create({
    name: nm, color, hoist: !!hoist, mentionable: !!mentionable, permissions: perms,
    reason: `נוצר דרך הפאנל: ${req.session.user}`,
  });
  res.json({ ok: true, id: role.id });
}));

app.post('/api/roles/delete', need('roles'), wrap(async (req, res) => {
  const { roleId } = req.body || {};
  if (!isId(roleId)) return res.status(400).json({ error: 'רול לא תקין' });
  const g = await getGuild();
  const role = g.roles.cache.get(roleId) || (await g.roles.fetch(roleId).catch(() => null));
  if (!role || role.id === g.id) return res.status(404).json({ error: 'הרול לא נמצא' });
  if (!role.editable) return res.status(403).json({ error: 'לבוט אין הרשאה למחוק את הרול הזה' });
  await role.delete(`נמחק דרך הפאנל: ${req.session.user}`);
  res.json({ ok: true });
}));

app.post('/api/members/role', need('roles'), wrap(async (req, res) => {
  const { userId, roleId, action } = req.body || {};
  if (!isId(userId) || !isId(roleId)) return res.status(400).json({ error: 'נתונים לא תקינים' });
  if (action !== 'add' && action !== 'remove') return res.status(400).json({ error: 'פעולה לא תקינה' });
  const g = await getGuild();
  const member = await g.members.fetch(userId).catch(() => null);
  const role = g.roles.cache.get(roleId) || (await g.roles.fetch(roleId).catch(() => null));
  if (!member || !role) return res.status(404).json({ error: 'משתמש או רול לא נמצאו' });
  if (!role.editable) return res.status(403).json({ error: 'לבוט אין הרשאה לנהל את הרול הזה (הרול שלו חייב להיות גבוה יותר)' });
  const why = `דרך הפאנל: ${req.session.user}`;
  if (action === 'add') await member.roles.add(role, why); else await member.roles.remove(role, why);
  res.json({ ok: true });
}));

// ----- notepad (private per panel user) -----
const noteKey = (req) => (req.isOwner ? 'owner' : req.session.uid);
app.get('/api/notes', need('notes'), (req, res) => res.json({ text: data.notes[noteKey(req)] || '' }));
app.put('/api/notes', need('notes'), (req, res) => {
  const text = String((req.body || {}).text || '');
  if (text.length > 100000) return res.status(400).json({ error: 'הפנקס ארוך מדי' });
  data.notes[noteKey(req)] = text;
  save();
  res.json({ ok: true });
});

// ----- change own password (panel users; the owner's password lives in config.json) -----
app.post('/api/me/password', (req, res) => {
  if (req.isOwner) return res.status(400).json({ error: 'הסיסמה של המנהל הראשי משתנה רק בקובץ config.json' });
  const u = data.users.find((x) => x.id === req.session.uid);
  const { current, next } = req.body || {};
  if (!checkPw(u, String(current || ''))) return res.status(403).json({ error: 'הסיסמה הנוכחית שגויה' });
  if (String(next || '').length < 6) return res.status(400).json({ error: 'הסיסמה החדשה חייבת להיות לפחות 6 תווים' });
  Object.assign(u, makePw(next));
  u.pwv = (u.pwv || 0) + 1;
  req.session.pv = u.pwv;
  save();
  res.json({ ok: true });
});

// ----- manage panel users (owner only) -----
const publicUser = (u) => ({
  id: u.id, username: u.username, permissions: u.permissions, createdAt: u.createdAt,
  discordId: u.discordId || null, discordName: u.discordName || null,
});
app.get('/api/users', ownerOnly, (req, res) => res.json({ users: data.users.map(publicUser) }));

// validates a Discord ID: format, unique among panel users, and actually a member of the server
async function checkDiscordId(raw, exceptUserId) {
  const did = String(raw || '').trim();
  if (!isId(did)) return { error: 'חובה להזין מזהה דיסקורד תקין (מספר של 17 עד 20 ספרות)' };
  if (data.users.some((u) => u.discordId === did && u.id !== exceptUserId)) return { error: 'המזהה הזה כבר מקושר למשתמש אחר בפאנל' };
  const g = await getGuild();
  const m = await g.members.fetch(did).catch(() => null);
  if (!m) return { error: 'המשתמש הזה לא נמצא בשרת הדיסקורד. בדוק שהמזהה נכון.' };
  return { discordId: did, discordName: m.user.username };
}

app.post('/api/users', ownerOnly, wrap(async (req, res) => {
  const { username, password, permissions, discordId } = req.body || {};
  const un = clean(username, 32);
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(un)) return res.status(400).json({ error: 'שם משתמש: 3 עד 32 תווים באנגלית, ספרות, נקודה, מקף או קו תחתון' });
  if (String(password || '').length < 6) return res.status(400).json({ error: 'הסיסמה חייבת להיות לפחות 6 תווים' });
  if (un.toLowerCase() === panel.username.toLowerCase() || data.users.some((u) => u.username.toLowerCase() === un.toLowerCase()))
    return res.status(409).json({ error: 'שם המשתמש כבר קיים' });
  const d = await checkDiscordId(discordId);
  if (d.error) return res.status(400).json({ error: d.error });
  const user = {
    id: crypto.randomBytes(8).toString('hex'), username: un, ...makePw(password), pwv: 0,
    discordId: d.discordId, discordName: d.discordName, permissions: cleanPerms(permissions), createdAt: Date.now(),
  };
  data.users.push(user);
  save();
  res.json({ ok: true, user: publicUser(user) });
}));

app.post('/api/users/update', ownerOnly, wrap(async (req, res) => {
  const { id, permissions, password, discordId } = req.body || {};
  const u = data.users.find((x) => x.id === id);
  if (!u) return res.status(404).json({ error: 'המשתמש לא נמצא' });
  if (discordId !== undefined) {
    const d = await checkDiscordId(discordId, u.id);
    if (d.error) return res.status(400).json({ error: d.error });
    u.discordId = d.discordId; u.discordName = d.discordName;
  }
  if (permissions !== undefined) u.permissions = cleanPerms(permissions);
  if (password) {
    if (String(password).length < 6) return res.status(400).json({ error: 'הסיסמה חייבת להיות לפחות 6 תווים' });
    Object.assign(u, makePw(password));
    u.pwv = (u.pwv || 0) + 1; // logs the user out everywhere
  }
  save();
  res.json({ ok: true });
}));

app.post('/api/users/delete', ownerOnly, (req, res) => {
  const { id } = req.body || {};
  if (!data.users.some((x) => x.id === id)) return res.status(404).json({ error: 'המשתמש לא נמצא' });
  data.users = data.users.filter((x) => x.id !== id);
  delete data.notes[id];
  save();
  res.json({ ok: true });
});

// ----- points system: shop, daily reward, codes (economy.js) -----
require('./economy')({ app, client, config, data, save, getGuild, need, needAny, deny, wrap, clean, isId });

app.listen(panel.port, panel.host, () => console.log(`✔ הפאנל פעיל: http://${panel.host}:${panel.port}`));
