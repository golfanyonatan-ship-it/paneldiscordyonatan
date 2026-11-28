const $ = (s) => document.querySelector(s);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
}

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch('/api' + path, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch {}
  if (r.status === 401 && path !== '/login') { showLogin(); throw new Error('נדרשת התחברות'); }
  if (!r.ok) throw new Error(data.error || 'שגיאה');
  return data;
}

let toastTimer;
function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg; t.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 3500);
}

const fmtDate = (ts) => (ts ? new Date(ts).toLocaleDateString('he-IL') : '');
const fmtDateTime = (ts) => new Date(ts).toLocaleString('he-IL');
const dmNote = (r) => (r.dmSent === false ? ' (לא הצלחתי לשלוח לו הודעה פרטית)' : '');

// ---------- permissions ----------
let me = { user: '', owner: false, permissions: [], currency: 'נקודות' };
const can = (p) => me.owner || me.permissions.includes(p);
const PERM_LABELS_ALL = {
  view: 'צפייה בחברים, חסומים ואזהרות', warn: 'מתן ומחיקת אזהרות', kick: 'הרחקה', ban: 'חסימה',
  unban: 'ביטול חסימה', send: 'הודעות לחדרים', dm: 'הודעה פרטית למשתמש', dmAll: 'הודעות פרטיות המוניות',
  roles: 'ניהול רולים', notes: 'פנקס אישי',
  shop: 'ניהול החנות והרכישות', points: 'ניהול נקודות וחדרים (פרס יומי, מימוש קודים)', codes: 'יצירה וצפייה בקודים',
};
const TAB_RULES = {
  members: () => can('view'), bans: () => can('view'), warnings: () => can('view'),
  messages: () => can('send') || can('dm') || can('dmAll'),
  roles: () => can('roles'), shop: () => can('shop'), points: () => can('points'), codes: () => can('codes'), notes: () => can('notes'), users: () => me.owner,
};

// ---------- screens ----------
function showLogin() { $('#app').hidden = true; $('#login').hidden = false; $('#u').focus(); }
async function showApp(m) {
  try { me = m && m.permissions ? m : await api('/me'); } catch { return; }
  notesLoaded = false;
  $('#login').hidden = true; $('#app').hidden = false;
  $('#who').textContent = me.user + (me.owner ? ' · מנהל ראשי' : '');
  $('#changePw').hidden = me.owner;
  let first = null;
  document.querySelectorAll('.tab').forEach((t) => {
    const ok = TAB_RULES[t.dataset.tab]();
    t.hidden = !ok;
    if (ok && !first) first = t.dataset.tab;
  });
  loadGuild();
  if (first) activateTab(first);
  else $('#membersList').replaceChildren(empty('אין לך הרשאות בפאנל. פנה למנהל.'));
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    await api('/login', { method: 'POST', body: { username: $('#u').value, password: $('#p').value } });
    $('#p').value = '';
    showApp();
  } catch (err) { $('#loginErr').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); showLogin(); });

async function loadGuild() {
  try {
    const g = await api('/guild');
    $('#gname').textContent = g.name;
    $('#gsub').textContent = g.memberCount + ' חברים';
    $('#gicon').replaceChildren(g.icon ? h('img', { class: 'gicon', src: g.icon, alt: '' }) : document.createTextNode(g.name.slice(0, 1)));
  } catch (e) { toast(e.message, 'bad'); }
}

// ---------- generic dialog ----------
// fields: {name,label,type:'text'|'textarea'|'select'|'checkbox'|'duration', options:[{v,t}], value, placeholder}
function openDialog({ title, sub, fields = [], okText, okClass = '', onSubmit }) {
  const form = $('#dlgForm');
  const refs = {};
  form.replaceChildren(h('h3', {}, title), sub ? h('p', { class: 'sub' }, sub) : null);

  for (const f of fields) {
    let control, wrap;
    if (f.type === 'checkbox') {
      control = h('input', { type: 'checkbox', checked: f.value ? true : null });
      wrap = h('label', { class: 'check' }, control, f.label);
    } else if (f.type === 'select') {
      control = h('select', {}, f.options.map((o) => h('option', { value: o.v }, o.t)));
      if (f.value != null) control.value = f.value;
      wrap = h('label', {}, f.label, control);
    } else if (f.type === 'textarea') {
      control = h('textarea', { maxlength: 2000, placeholder: f.placeholder || '' });
      wrap = h('label', {}, f.label, control);
    } else if (f.type === 'duration') {
      const preset = h('select', {}, [
        ['0', 'לצמיתות'], ['60', 'שעה'], ['360', '6 שעות'], ['1440', 'יום'], ['4320', '3 ימים'],
        ['10080', 'שבוע'], ['43200', '30 יום'], ['custom', 'זמן מותאם אישית…'],
      ].map(([v, t]) => h('option', { value: v }, t)));
      const num = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'מספר', value: '1' });
      const unit = h('select', {}, [['1', 'דקות'], ['60', 'שעות'], ['1440', 'ימים']].map(([v, t]) => h('option', { value: v }, t)));
      unit.value = '60';
      const custom = h('div', { class: 'two', hidden: true }, num, unit);
      preset.addEventListener('change', () => (custom.hidden = preset.value !== 'custom'));
      control = {
        get value() {
          if (preset.value !== 'custom') return Number(preset.value) * 60000;
          return Math.round((parseFloat(num.value) || 0) * Number(unit.value) * 60000);
        },
      };
      wrap = h('label', {}, f.label, preset, custom);
    } else {
      control = h('input', { type: f.type === 'password' ? 'password' : 'text', maxlength: 400, placeholder: f.placeholder || '', autocomplete: f.type === 'password' ? 'new-password' : 'off' });
      wrap = h('label', {}, f.label, control);
    }
    if (f.type !== 'checkbox' && f.type !== 'duration' && f.value != null && f.type !== 'select') control.value = f.value;
    refs[f.name] = { control, type: f.type };
    form.append(wrap);
  }

  const ok = h('button', { class: 'btn ' + okClass, type: 'submit' }, okText);
  const cancel = h('button', { class: 'btn ghost', type: 'button', onclick: () => $('#dlg').close() }, 'ביטול');
  form.append(h('div', { class: 'dlg-actions' }, ok, cancel));

  form.onsubmit = async (e) => {
    e.preventDefault();
    const values = {};
    for (const [k, r] of Object.entries(refs)) values[k] = r.type === 'checkbox' ? r.control.checked : r.type === 'duration' ? r.control.value : r.type === 'password' ? r.control.value : r.control.value.trim();
    ok.disabled = true;
    try { await onSubmit(values); $('#dlg').close(); }
    catch (err) { toast(err.message, 'bad'); }
    finally { ok.disabled = false; }
  };
  $('#dlg').showModal();
  const first = form.querySelector('input[type=text],textarea,select');
  if (first) first.focus();
}

// ---------- shared row ----------
function personRow(p, actions, meta, extra) {
  return h('div', { class: 'row' },
    h('img', { class: 'av', src: p.avatar, alt: '', loading: 'lazy' }),
    h('div', { class: 'who' },
      h('div', { class: 'n' },
        p.displayName || p.username,
        p.bot ? h('span', { class: 'tag bot' }, 'בוט') : null,
        p.topRole ? h('span', { class: 'tag' }, p.topRole) : null,
        p.warnings ? h('span', { class: 'badge' }, p.warnings + ' אזהרות') : null,
        p.points ? h('span', { class: 'tag' }, p.points.toLocaleString('he-IL') + ' ' + me.currency) : null),
      h('div', { class: 'm' }, meta),
      extra || null),
    h('div', { class: 'acts' }, actions));
}
const empty = (msg) => h('div', { class: 'empty' }, msg);

// ---------- roles cache ----------
async function getRoles() { return (await api('/roles')).roles; }

// ---------- members ----------
async function loadMembers() {
  const list = $('#membersList');
  list.replaceChildren(empty('טוען…'));
  try {
    const { members } = await api('/members?q=' + encodeURIComponent($('#q').value.trim()));
    if (!members.length) return list.replaceChildren(empty('לא נמצאו חברים. נסה חיפוש אחר.'));
    list.replaceChildren(...members.map((m) => personRow(m, [
      can('roles') ? h('button', { class: 'btn ghost sm', onclick: () => memberRoleDialog(m) }, 'רולים') : null,
      can('points') ? h('button', { class: 'btn ghost sm', onclick: () => pointsDialog(m.id, nameOf(m)) }, me.currency) : null,
      can('dm') ? h('button', { class: 'btn ghost sm', onclick: () => dmDialog(m) }, 'הודעה') : null,
      can('warn') ? h('button', { class: 'btn ghost sm', onclick: () => warnDialog(m) }, 'אזהרה') : null,
      can('kick') ? h('button', { class: 'btn kick sm', disabled: m.kickable ? null : true, title: m.kickable ? '' : 'לבוט אין הרשאה', onclick: () => kickDialog(m) }, 'הרחק') : null,
      can('ban') ? h('button', { class: 'btn ban sm', disabled: m.bannable ? null : true, title: m.bannable ? '' : 'לבוט אין הרשאה', onclick: () => banDialog(m) }, 'חסום') : null,
    ].filter(Boolean), `@${m.username} · ${m.id}` + (m.joinedAt ? ` · הצטרף ${fmtDate(m.joinedAt)}` : ''))));
  } catch (e) { list.replaceChildren(empty(e.message)); }
}
let searchTimer;
$('#q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadMembers, 350); });

const nameOf = (m) => m.displayName || m.username;

function kickDialog(m) {
  openDialog({
    title: 'הרחקת ' + nameOf(m), sub: 'המשתמש יוצא מהשרת ויכול להצטרף שוב עם קישור הזמנה.',
    fields: [
      { name: 'reason', label: 'סיבה (תירשם ביומן השרת)', type: 'text', placeholder: 'למשל: ספאם' },
      { name: 'notify', label: 'שלח לו הודעה פרטית על ההרחקה', type: 'checkbox', value: true },
    ],
    okText: 'הרחק', okClass: 'kick',
    onSubmit: async (v) => {
      const r = await api('/kick', { method: 'POST', body: { userId: m.id, reason: v.reason, notify: v.notify } });
      toast('המשתמש הורחק' + (v.notify ? dmNote(r) : ''), 'good'); loadMembers(); loadGuild();
    },
  });
}

function banDialog(m) {
  openDialog({
    title: 'חסימת ' + nameOf(m), sub: 'בחר לכמה זמן לחסום. בסיום הזמן הבוט יבטל את החסימה אוטומטית.',
    fields: [
      { name: 'duration', label: 'משך החסימה', type: 'duration' },
      { name: 'reason', label: 'סיבה (תירשם ביומן השרת)', type: 'text', placeholder: 'למשל: הטרדה' },
      { name: 'days', label: 'מחיקת הודעות אחרונות', type: 'select', options: [{ v: '0', t: 'אל תמחק' }, { v: '1', t: 'יום אחרון' }, { v: '7', t: '7 ימים אחרונים' }] },
      { name: 'notify', label: 'שלח לו הודעה פרטית עם משך החסימה והסיבה', type: 'checkbox', value: true },
    ],
    okText: 'חסום', okClass: 'ban',
    onSubmit: async (v) => {
      const r = await api('/ban', { method: 'POST', body: { userId: m.id, reason: v.reason, deleteDays: v.days, durationMs: v.duration, notify: v.notify } });
      toast('המשתמש נחסם' + (v.notify ? dmNote(r) : ''), 'good'); loadMembers(); loadGuild();
    },
  });
}

function warnDialog(m) {
  openDialog({
    title: 'אזהרה ל-' + nameOf(m),
    fields: [
      { name: 'reason', label: 'סיבה', type: 'text', placeholder: 'למשל: שפה לא הולמת' },
      { name: 'notify', label: 'שלח לו הודעה פרטית', type: 'checkbox', value: true },
    ],
    okText: 'תן אזהרה', okClass: 'kick',
    onSubmit: async (v) => {
      const r = await api('/warn', { method: 'POST', body: { userId: m.id, reason: v.reason, notify: v.notify } });
      toast(`האזהרה נרשמה (סך הכל ${r.total})` + (v.notify ? dmNote(r) : ''), 'good'); loadMembers();
    },
  });
}

function dmDialog(m) {
  openDialog({
    title: 'הודעה פרטית ל-' + nameOf(m),
    fields: [{ name: 'content', label: 'הודעה', type: 'textarea' }],
    okText: 'שלח',
    onSubmit: async (v) => {
      const r = await api('/dm', { method: 'POST', body: { target: 'user', userId: m.id, content: v.content } });
      if (!r.ok) throw new Error('לא ניתן לשלוח לו הודעה פרטית (כנראה שחסם הודעות)');
      toast('ההודעה נשלחה', 'good');
    },
  });
}

async function memberRoleDialog(m) {
  let roles;
  try { roles = (await getRoles()).filter((r) => !r.managed && r.editable); } catch (e) { return toast(e.message, 'bad'); }
  if (!roles.length) return toast('אין רולים שהבוט יכול לנהל. העלה את הרול של הבוט בהגדרות השרת.', 'bad');
  openDialog({
    title: 'רולים ל-' + nameOf(m),
    fields: [
      { name: 'action', label: 'פעולה', type: 'select', options: [{ v: 'add', t: 'הוסף רול' }, { v: 'remove', t: 'הסר רול' }] },
      { name: 'roleId', label: 'רול', type: 'select', options: roles.map((r) => ({ v: r.id, t: r.name })) },
    ],
    okText: 'בצע',
    onSubmit: async (v) => {
      await api('/members/role', { method: 'POST', body: { userId: m.id, roleId: v.roleId, action: v.action } });
      toast(v.action === 'add' ? 'הרול נוסף' : 'הרול הוסר', 'good'); loadMembers();
    },
  });
}

// ---------- bans ----------
async function loadBans() {
  const list = $('#bansList');
  list.replaceChildren(empty('טוען…'));
  try {
    const { bans } = await api('/bans');
    if (!bans.length) return list.replaceChildren(empty('אין משתמשים חסומים.'));
    list.replaceChildren(...bans.map((b) => personRow({ ...b, displayName: b.username }, [
      can('unban') ? h('button', { class: 'btn ghost sm', onclick: () => unban(b) }, 'בטל חסימה') : null,
    ].filter(Boolean), `${b.id}` + (b.reason ? ` · ${b.reason}` : ''),
    h('div', { class: 'warn-text' }, b.until ? `חסימה זמנית, תוסר ב-${fmtDateTime(b.until)}` : 'חסימה לצמיתות'))));
  } catch (e) { list.replaceChildren(empty(e.message)); }
}
async function unban(b) {
  if (!confirm(`לבטל את החסימה של ${b.username}?`)) return;
  try { await api('/unban', { method: 'POST', body: { userId: b.id } }); toast('החסימה בוטלה', 'good'); loadBans(); loadGuild(); }
  catch (e) { toast(e.message, 'bad'); }
}

// ---------- warnings ----------
async function loadWarnings() {
  const list = $('#warnList');
  list.replaceChildren(empty('טוען…'));
  try {
    const { warnings } = await api('/warnings');
    if (!warnings.length) return list.replaceChildren(empty('עדיין לא ניתנו אזהרות.'));
    list.replaceChildren(...warnings.map((w) => personRow({ ...w, displayName: w.username }, [
      can('warn') ? h('button', { class: 'btn ghost sm', onclick: () => removeWarning(w) }, 'מחק אזהרה') : null,
    ].filter(Boolean), `${w.userId} · ${fmtDateTime(w.at)} · ע״י ${w.by}`, h('div', { class: 'warn-text' }, w.reason))));
  } catch (e) { list.replaceChildren(empty(e.message)); }
}
async function removeWarning(w) {
  try { await api('/warnings/remove', { method: 'POST', body: { id: w.id } }); toast('האזהרה נמחקה', 'good'); loadWarnings(); }
  catch (e) { toast(e.message, 'bad'); }
}

// ---------- messages ----------
async function loadMessages() {
  $('#panelChannel').hidden = !can('send');
  $('#panelDm').hidden = !(can('dm') || can('dmAll'));
  const opts = [];
  if (can('dmAll')) opts.push(['all', 'כל חברי השרת'], ['role', 'חברי רול מסוים']);
  if (can('dm')) opts.push(['user', 'משתמש אחד (לפי מזהה)']);
  $('#dmTarget').replaceChildren(...opts.map(([v, t]) => h('option', { value: v }, t)));
  $('#dmTarget').dispatchEvent(new Event('change'));
  try {
    if (can('send')) {
      const { channels } = await api('/channels');
      $('#chSel').replaceChildren(...channels.map((c) => h('option', { value: c.id }, '#' + c.name + (c.category ? ` (${c.category})` : ''))));
    }
    if (can('dmAll')) {
      const roles = await getRoles();
      $('#dmRole').replaceChildren(...roles.map((r) => h('option', { value: r.id }, r.name)));
    }
  } catch (e) { toast(e.message, 'bad'); }
}

$('#chSend').addEventListener('click', async () => {
  const btn = $('#chSend'); btn.disabled = true;
  try {
    await api('/send', { method: 'POST', body: { channelId: $('#chSel').value, content: $('#chText').value, allowEveryone: $('#chEveryone').checked } });
    $('#chText').value = ''; toast('ההודעה נשלחה לחדר', 'good');
  } catch (e) { toast(e.message, 'bad'); } finally { btn.disabled = false; }
});

$('#dmTarget').addEventListener('change', () => {
  const t = $('#dmTarget').value;
  $('#dmRoleWrap').hidden = t !== 'role';
  $('#dmUserWrap').hidden = t !== 'user';
});

let dmPoll;
$('#dmSend').addEventListener('click', async () => {
  const target = $('#dmTarget').value;
  const content = $('#dmText').value;
  if (target !== 'user' && !confirm('לשלוח את ההודעה לכל הנמענים שנבחרו? אי אפשר לבטל אחרי השליחה.')) return;
  const btn = $('#dmSend'); btn.disabled = true;
  try {
    const r = await api('/dm', { method: 'POST', body: { target, roleId: $('#dmRole').value, userId: $('#dmUser').value.trim(), content } });
    if (target === 'user') {
      if (!r.ok) throw new Error('לא ניתן לשלוח למשתמש הזה הודעה פרטית');
      toast('ההודעה נשלחה', 'good'); $('#dmText').value = '';
    } else {
      toast(`השליחה התחילה: ${r.total} נמענים`, 'good'); $('#dmText').value = ''; pollDm();
    }
  } catch (e) { toast(e.message, 'bad'); } finally { btn.disabled = false; }
});

async function pollDm() {
  clearTimeout(dmPoll);
  try {
    const { job } = await api('/dm/status');
    if (!job) return;
    $('#dmProgressWrap').hidden = false;
    const done = job.sent + job.failed;
    $('#dmBar').style.width = Math.round((done / job.total) * 100) + '%';
    $('#dmStatus').textContent = job.done
      ? `הסתיים: נשלחו ${job.sent}, נכשלו ${job.failed} מתוך ${job.total}`
      : `שולח… ${done} מתוך ${job.total} (נכשלו ${job.failed})`;
    if (!job.done) dmPoll = setTimeout(pollDm, 2000);
  } catch {}
}

// ---------- roles ----------
const PERM_LABELS = {
  ManageMessages: 'ניהול הודעות', ModerateMembers: 'טיים-אאוט לחברים', KickMembers: 'הרחקת חברים',
  BanMembers: 'חסימת חברים', ManageNicknames: 'ניהול כינויים', MentionEveryone: 'תיוג @everyone',
};
$('#rPerms').replaceChildren(...Object.entries(PERM_LABELS).map(([k, t]) =>
  h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-perm': k }), t)));

async function loadRoles() {
  const list = $('#rolesList');
  list.replaceChildren(empty('טוען…'));
  try {
    const roles = await getRoles();
    if (!roles.length) return list.replaceChildren(empty('אין רולים בשרת.'));
    list.replaceChildren(...roles.map((r) => h('div', { class: 'row' },
      h('div', { class: 'swatch', style: `background:${r.color || 'var(--raised)'}` }),
      h('div', { class: 'who' },
        h('div', { class: 'n' }, r.name, r.managed ? h('span', { class: 'tag' }, 'של בוט/אינטגרציה') : null),
        h('div', { class: 'm' }, r.id)),
      h('div', { class: 'acts' },
        h('button', { class: 'btn ban sm', disabled: r.editable && !r.managed ? null : true, title: r.editable ? '' : 'אין הרשאה', onclick: () => deleteRole(r) }, 'מחק')))));
  } catch (e) { list.replaceChildren(empty(e.message)); }
}

$('#rCreate').addEventListener('click', async () => {
  const btn = $('#rCreate'); btn.disabled = true;
  try {
    const permissions = [...document.querySelectorAll('#rPerms input:checked')].map((i) => i.dataset.perm);
    await api('/roles', { method: 'POST', body: {
      name: $('#rName').value, color: $('#rColor').value,
      hoist: $('#rHoist').checked, mentionable: $('#rMention').checked, permissions,
    } });
    $('#rName').value = ''; toast('הרול נוצר', 'good'); loadRoles();
  } catch (e) { toast(e.message, 'bad'); } finally { btn.disabled = false; }
});

async function deleteRole(r) {
  if (!confirm(`למחוק את הרול "${r.name}"? זה יסיר אותו מכל מי שיש לו.`)) return;
  try { await api('/roles/delete', { method: 'POST', body: { roleId: r.id } }); toast('הרול נמחק', 'good'); loadRoles(); }
  catch (e) { toast(e.message, 'bad'); }
}

// ---------- notepad (autosave) ----------
let notesTimer, notesLoaded = false;
async function loadNotes() {
  if (notesLoaded) return;
  try { $('#notes').value = (await api('/notes')).text; notesLoaded = true; } catch (e) { toast(e.message, 'bad'); }
}
$('#notes').addEventListener('input', () => {
  $('#notesState').textContent = 'כותב…';
  clearTimeout(notesTimer);
  notesTimer = setTimeout(async () => {
    try { await api('/notes', { method: 'PUT', body: { text: $('#notes').value } }); $('#notesState').textContent = 'נשמר ✓'; }
    catch (e) { $('#notesState').textContent = 'השמירה נכשלה: ' + e.message; }
  }, 700);
});

$('#changePw').addEventListener('click', () => openDialog({
  title: 'החלפת סיסמה',
  fields: [
    { name: 'current', label: 'סיסמה נוכחית', type: 'password' },
    { name: 'next', label: 'סיסמה חדשה (לפחות 6 תווים)', type: 'password' },
  ],
  okText: 'שמור סיסמה',
  onSubmit: async (v) => {
    await api('/me/password', { method: 'POST', body: { current: v.current, next: v.next } });
    toast('הסיסמה הוחלפה', 'good');
  },
}));

// ---------- panel users (owner) ----------
const permChecks = (container, selected = []) =>
  container.replaceChildren(...Object.entries(PERM_LABELS_ALL).map(([k, t]) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-perm': k, checked: selected.includes(k) ? true : null }), t)));
permChecks($('#nuPerms'), ['view']);

async function loadUsers() {
  const list = $('#usersList');
  list.replaceChildren(empty('טוען…'));
  try {
    const { users } = await api('/users');
    const ownerRow = h('div', { class: 'row' },
      h('div', { class: 'initial' }, me.user.slice(0, 1)),
      h('div', { class: 'who' }, h('div', { class: 'n' }, me.user, h('span', { class: 'tag bot' }, 'מנהל ראשי')),
        h('div', { class: 'm' }, 'כל ההרשאות. נקבע בקובץ config.json')),
      h('div', { class: 'acts' }));
    list.replaceChildren(ownerRow, ...users.map((u) => h('div', { class: 'row' },
      h('div', { class: 'initial' }, u.username.slice(0, 1)),
      h('div', { class: 'who' },
        h('div', { class: 'n' }, u.username),
        h('div', { class: 'm' }, (u.discordId ? `דיסקורד: ${u.discordName || ''} · ${u.discordId}` : 'ללא מזהה דיסקורד, לא יוכל לאפס סיסמה') + ' · נוצר ' + fmtDate(u.createdAt)),
        h('div', { class: 'tags' }, u.permissions.length ? u.permissions.map((p) => h('span', { class: 'tag' }, PERM_LABELS_ALL[p])) : h('span', { class: 'tag' }, 'ללא הרשאות'))),
      h('div', { class: 'acts' },
        h('button', { class: 'btn ghost sm', onclick: () => editUserPerms(u) }, 'הרשאות'),
        h('button', { class: 'btn ghost sm', onclick: () => editUserDiscord(u) }, 'מזהה דיסקורד'),
        h('button', { class: 'btn ghost sm', onclick: () => resetUserPass(u) }, 'סיסמה חדשה'),
        h('button', { class: 'btn ban sm', onclick: () => deleteUser(u) }, 'מחק')))));
  } catch (e) { list.replaceChildren(empty(e.message)); }
}

$('#nuCreate').addEventListener('click', async () => {
  const btn = $('#nuCreate'); btn.disabled = true;
  try {
    const permissions = [...document.querySelectorAll('#nuPerms input:checked')].map((i) => i.dataset.perm);
    await api('/users', { method: 'POST', body: { username: $('#nuName').value, password: $('#nuPass').value, discordId: $('#nuDiscord').value.trim(), permissions } });
    $('#nuName').value = ''; $('#nuPass').value = ''; $('#nuDiscord').value = ''; permChecks($('#nuPerms'), ['view']);
    toast('המשתמש נוצר', 'good'); loadUsers();
  } catch (e) { toast(e.message, 'bad'); } finally { btn.disabled = false; }
});

function editUserPerms(u) {
  openDialog({
    title: 'הרשאות של ' + u.username,
    sub: 'השינוי נכנס לתוקף מיד, גם אם המשתמש מחובר עכשיו.',
    fields: Object.entries(PERM_LABELS_ALL).map(([k, t]) => ({ name: k, label: t, type: 'checkbox', value: u.permissions.includes(k) })),
    okText: 'שמור',
    onSubmit: async (v) => {
      await api('/users/update', { method: 'POST', body: { id: u.id, permissions: Object.keys(PERM_LABELS_ALL).filter((k) => v[k]) } });
      toast('ההרשאות עודכנו', 'good'); loadUsers();
    },
  });
}
function editUserDiscord(u) {
  openDialog({
    title: 'מזהה דיסקורד של ' + u.username,
    sub: 'המשתמש יוכל לאפס סיסמה עם /resetpassword רק מהחשבון הזה.',
    fields: [{ name: 'discordId', label: 'מזהה דיסקורד', type: 'text', value: u.discordId || '' }],
    okText: 'שמור',
    onSubmit: async (v) => {
      await api('/users/update', { method: 'POST', body: { id: u.id, discordId: v.discordId } });
      toast('המזהה עודכן', 'good'); loadUsers();
    },
  });
}
function resetUserPass(u) {
  openDialog({
    title: 'סיסמה חדשה ל-' + u.username,
    fields: [{ name: 'password', label: 'סיסמה חדשה (לפחות 6 תווים)', type: 'text' }],
    okText: 'שמור סיסמה',
    onSubmit: async (v) => {
      await api('/users/update', { method: 'POST', body: { id: u.id, password: v.password } });
      toast('הסיסמה עודכנה', 'good');
    },
  });
}
async function deleteUser(u) {
  if (!confirm(`למחוק את המשתמש "${u.username}"? הוא ינותק מיד והפנקס שלו יימחק.`)) return;
  try { await api('/users/delete', { method: 'POST', body: { id: u.id } }); toast('המשתמש נמחק', 'good'); loadUsers(); }
  catch (e) { toast(e.message, 'bad'); }
}

// ---------- tabs ----------
const loaders = {
  members: loadMembers, bans: loadBans, warnings: loadWarnings,
  messages: () => { loadMessages(); if (can('dmAll')) pollDm(); },
  roles: loadRoles, notes: loadNotes, users: loadUsers,
};
function activateTab(name) {
  document.querySelectorAll('.tab').forEach((x) => x.setAttribute('aria-selected', x.dataset.tab === name));
  document.querySelectorAll('.pane').forEach((p) => (p.hidden = p.id !== 'pane-' + name));
  loaders[name]();
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => activateTab(t.dataset.tab)));

// ---------- start ----------
api('/me').then((m) => showApp(m)).catch(showLogin);
