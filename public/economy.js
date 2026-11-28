// לשוניות הנקודות: חנות, נקודות, קודים. משתמש בפונקציות מ-app.js (h, api, openDialog, toast...).
const fmtNum = (n) => Number(n).toLocaleString('he-IL');
const copyText = async (t) => {
  try { await navigator.clipboard.writeText(t); toast('הועתק', 'good'); }
  catch { toast('ההעתקה נכשלה, סמן והעתק ידנית', 'bad'); }
};
const initialOf = (name) => h('div', { class: 'initial' }, String(name || '?').slice(0, 1));

// ---------- room card (shop / daily / claim) ----------
function roomCard(key, heading, hint, cfg, channels, { amount = false, onSaved } = {}) {
  const sel = h('select', {},
    h('option', { value: '' }, '— לא הוגדר —'),
    h('option', { value: '__new' }, '➕ צור חדר חדש…'),
    ...channels.map((c) => h('option', { value: c.id }, '#' + c.name + (c.category ? ` (${c.category})` : ''))));
  sel.value = cfg.channelId || '';
  if (sel.value !== (cfg.channelId || '')) sel.value = '';
  const newName = h('input', { type: 'text', maxlength: 100, placeholder: 'שם החדר החדש' });
  const newWrap = h('label', { hidden: true }, 'שם החדר החדש', newName);
  sel.addEventListener('change', () => (newWrap.hidden = sel.value !== '__new'));
  const title = h('input', { type: 'text', maxlength: 100, placeholder: 'כותרת ההודעה בחדר' });
  title.value = cfg.title || '';
  const desc = h('textarea', { maxlength: 1000, placeholder: 'טקסט תיאור (לא חובה)' });
  desc.value = cfg.description || '';
  const amt = amount ? h('input', { type: 'text', inputmode: 'numeric' }) : null;
  if (amt) amt.value = cfg.amount || '';
  const btn = h('button', { class: 'btn' }, 'שמור ופרסם בחדר');
  btn.addEventListener('click', async () => {
    if (!sel.value) return toast('בחר חדר או צור חדר חדש', 'bad');
    btn.disabled = true;
    try {
      await api('/economy/room', { method: 'POST', body: { room: key, channelId: sel.value, newName: newName.value, title: title.value, description: desc.value, amount: amt ? amt.value : undefined } });
      toast('נשמר ופורסם בחדר', 'good');
      onSaved && onSaved();
    } catch (e) { toast(e.message, 'bad'); } finally { btn.disabled = false; }
  });
  return h('div', { class: 'panel' },
    h('h3', {}, heading), h('p', { class: 'hint' }, hint),
    h('label', {}, 'חדר', sel), newWrap,
    h('label', {}, 'כותרת', title),
    amt ? h('label', {}, `כמות ${me.currency} בכל קבלה`, amt) : null,
    h('label', {}, 'תיאור', desc),
    h('div', {}, btn, cfg.published ? h('span', { class: 'save-state', style: 'margin-inline-start:12px' }, 'ההודעה פורסמה בחדר ✓') : null));
}

// ---------- points adjust dialog (also used from the members tab) ----------
function pointsDialog(userId, name) {
  openDialog({
    title: `${me.currency} של ${name}`,
    fields: [
      { name: 'action', label: 'פעולה', type: 'select', options: [{ v: 'add', t: 'הוסף' }, { v: 'remove', t: 'הורד' }, { v: 'set', t: 'קבע יתרה' }] },
      { name: 'amount', label: 'כמות', type: 'text', placeholder: 'מספר שלם' },
      { name: 'reason', label: 'סיבה (לא חובה)', type: 'text' },
    ],
    okText: 'בצע',
    onSubmit: async (v) => {
      const r = await api('/points/adjust', { method: 'POST', body: { userId, action: v.action, amount: v.amount, reason: v.reason } });
      toast(`היתרה החדשה: ${fmtNum(r.balance)}`, 'good');
      if ($('#pane-points') && !$('#pane-points').hidden) loadPoints();
      else if ($('#pane-members') && !$('#pane-members').hidden) loadMembers();
    },
  });
}

// ---------- shop ----------
async function loadShop() {
  const pane = $('#pane-shop');
  pane.replaceChildren(empty('טוען…'));
  try {
    const [eco, shop, chans] = await Promise.all([api('/economy'), api('/shop'), api('/channels')]);
    me.currency = eco.currency;
    pane.replaceChildren(
      roomCard('shop', 'חדר החנות', 'הבוט מפרסם בחדר הזה את הכותרת ואת רשימת הפריטים, והחברים קונים מתפריט. אפשר לבחור חדר קיים או ליצור חדר חדש (שרק קורא, בלי כתיבה).', eco.rooms.shop, chans.channels, { onSaved: loadShop }),
      shopItemsPanel(shop.items),
      purchasesPanel(shop.purchases, shop.pending));
  } catch (e) { pane.replaceChildren(empty(e.message)); }
}

function shopItemsPanel(items) {
  const list = h('div', { class: 'list' }, items.length ? items.map((it) => h('div', { class: 'row' },
    initialOf('🛍'),
    h('div', { class: 'who' },
      h('div', { class: 'n' }, it.name),
      h('div', { class: 'tags' },
        h('span', { class: 'tag ok' }, `${fmtNum(it.price)} ${me.currency}`),
        it.stock != null ? h('span', { class: 'tag' }, it.stock <= 0 ? 'אזל' : `מלאי: ${fmtNum(it.stock)}`) : h('span', { class: 'tag' }, 'ללא הגבלת מלאי'),
        it.roleId ? h('span', { class: 'tag' }, 'מעניק רול') : h('span', { class: 'tag' }, 'מטופל ידנית')),
      it.description ? h('div', { class: 'warn-text' }, it.description) : null),
    h('div', { class: 'acts' },
      h('button', { class: 'btn ghost sm', onclick: () => itemDialog(it) }, 'עריכה'),
      h('button', { class: 'btn ban sm', onclick: () => deleteItem(it) }, 'מחק')))) : [empty('אין פריטים. הוסף את הראשון.')]);
  return h('div', {},
    h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: () => itemDialog() }, '➕ פריט חדש')),
    list);
}

async function itemDialog(it) {
  let roles = [];
  try { roles = (await getRoles()).filter((r) => !r.managed && r.editable); } catch {}
  openDialog({
    title: it ? 'עריכת פריט' : 'פריט חדש',
    sub: 'אם תבחר רול, הבוט ייתן אותו אוטומטית בקנייה. בלי רול, הרכישה תופיע ברשימה למטה והצוות יטפל בה.',
    fields: [
      { name: 'name', label: 'שם הפריט', type: 'text', value: it ? it.name : '' },
      { name: 'description', label: 'תיאור קצר (עד 100 תווים)', type: 'text', value: it ? it.description : '' },
      { name: 'price', label: `מחיר ב${me.currency}`, type: 'text', value: it ? String(it.price) : '' },
      { name: 'stock', label: 'מלאי (ריק = ללא הגבלה)', type: 'text', value: it && it.stock != null ? String(it.stock) : '' },
      { name: 'roleId', label: 'רול שמקבלים בקנייה', type: 'select', options: [{ v: '', t: 'ללא רול' }, ...roles.map((r) => ({ v: r.id, t: r.name }))], value: it ? it.roleId || '' : '' },
    ],
    okText: 'שמור',
    onSubmit: async (v) => {
      const r = await api('/shop/items', { method: 'POST', body: { id: it && it.id, ...v } });
      toast(r.published ? 'הפריט נשמר והחנות עודכנה' : 'הפריט נשמר (החנות בחדר לא עודכנה, בדוק שהחדר מוגדר)', r.published ? 'good' : '');
      loadShop();
    },
  });
}
async function deleteItem(it) {
  if (!confirm(`למחוק את "${it.name}" מהחנות?`)) return;
  try { await api('/shop/items/delete', { method: 'POST', body: { id: it.id } }); toast('הפריט נמחק', 'good'); loadShop(); }
  catch (e) { toast(e.message, 'bad'); }
}

function purchasesPanel(purchases, pending) {
  return h('div', { class: 'panel' },
    h('h3', {}, 'רכישות', pending ? h('span', { class: 'badge', style: 'margin-inline-start:8px' }, pending + ' ממתינות') : null),
    h('p', { class: 'hint' }, 'רכישות של פריטים בלי רול ממתינות לטיפול שלכם. אחרי שמסרתם את הפריט, סמנו "טופל".'),
    h('div', { class: 'list' }, purchases.length ? purchases.map((p) => h('div', { class: 'row' },
      initialOf(p.username),
      h('div', { class: 'who' },
        h('div', { class: 'n' }, p.username, h('span', { class: p.status === 'pending' ? 'tag warn' : 'tag used' }, p.status === 'pending' ? 'ממתין לטיפול' : 'טופל')),
        h('div', { class: 'm' }, `${p.userId} · ${fmtDateTime(p.at)}`),
        h('div', { class: 'warn-text' }, `${p.itemName} · ${fmtNum(p.price)} ${me.currency}`)),
      h('div', { class: 'acts' }, p.status === 'pending' ? h('button', { class: 'btn ghost sm', onclick: () => markDone(p) }, 'סמן כטופל') : null))) : [empty('עדיין אין רכישות.')]));
}
async function markDone(p) {
  try { await api('/shop/purchases/done', { method: 'POST', body: { id: p.id } }); loadShop(); }
  catch (e) { toast(e.message, 'bad'); }
}

// ---------- points ----------
const LEDGER_LABELS = { daily: 'פרס יומי', code: 'מימוש קוד', purchase: 'רכישה', adjust: 'שינוי ידני' };
async function loadPoints() {
  const pane = $('#pane-points');
  pane.replaceChildren(empty('טוען…'));
  try {
    const [eco, ov, chans] = await Promise.all([api('/economy'), api('/points/overview'), api('/channels')]);
    me.currency = eco.currency;

    const curName = h('input', { type: 'text', maxlength: 20 }); curName.value = eco.currency;
    const curBtn = h('button', { class: 'btn', onclick: async () => {
      try { await api('/economy/currency', { method: 'POST', body: { name: curName.value } }); toast('השם עודכן', 'good'); loadPoints(); }
      catch (e) { toast(e.message, 'bad'); }
    } }, 'שמור');
    const uid = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'מזהה משתמש בדיסקורד' });

    pane.replaceChildren(
      h('div', { class: 'panel' },
        h('h3', {}, 'שם המטבע'),
        h('div', { class: 'inline' }, h('label', { style: 'flex:1;min-width:200px' }, 'איך קוראים לנקודות', curName), curBtn)),
      roomCard('daily', 'חדר פרס יומי', 'כל חבר יכול ללחוץ על הכפתור פעם ב-24 שעות ולקבל את הכמות שתגדיר.', eco.rooms.daily, chans.channels, { amount: true, onSaved: loadPoints }),
      roomCard('claim', 'חדר מימוש קודים', 'החברים לוחצים על "מימוש קוד", מקלידים קוד שיצרת בלשונית "קודים", וכל קוד עובד פעם אחת בלבד.', eco.rooms.claim, chans.channels, { onSaved: loadPoints }),
      h('div', { class: 'panel' },
        h('h3', {}, 'שינוי יתרה לפי מזהה'),
        h('div', { class: 'inline' }, h('label', { style: 'flex:1;min-width:220px' }, 'מזהה משתמש', uid),
          h('button', { class: 'btn', onclick: () => (/^\d{17,20}$/.test(uid.value.trim()) ? pointsDialog(uid.value.trim(), uid.value.trim()) : toast('מזהה לא תקין', 'bad')) }, 'המשך')),
        h('p', { class: 'hint' }, 'אפשר גם מלשונית "חברי השרת", כפתור ' + eco.currency + ' ליד כל חבר.')),
      h('h3', { style: 'margin:8px 0 10px' }, 'מובילים'),
      h('div', { class: 'list', style: 'margin-bottom:20px' }, ov.top.length ? ov.top.map((u, n) => h('div', { class: 'row plain' },
        h('div', { class: 'who' }, h('div', { class: 'n' }, `${n + 1}. ${u.name}`), h('div', { class: 'm' }, u.id)),
        h('div', { class: 'acts' }, h('span', { class: 'tag ok' }, fmtNum(u.bal) + ' ' + eco.currency), h('button', { class: 'btn ghost sm', onclick: () => pointsDialog(u.id, u.name) }, 'שנה')))) : [empty('עדיין אין יתרות.')]),
      h('h3', { style: 'margin:8px 0 10px' }, 'פעילות אחרונה'),
      h('div', { class: 'list' }, ov.ledger.length ? ov.ledger.map((l) => h('div', { class: 'row plain' },
        h('div', { class: 'who' },
          h('div', { class: 'n' }, l.name, h('span', { class: 'tag' }, LEDGER_LABELS[l.type] || l.type)),
          h('div', { class: 'm' }, fmtDateTime(l.at) + (l.note ? ` · ${l.note}` : '') + (l.by ? ` · ע״י ${l.by}` : ''))),
        h('div', { class: 'acts' }, h('span', { class: l.delta >= 0 ? 'tag ok' : 'tag warn' }, (l.delta >= 0 ? '+' : '') + fmtNum(l.delta))))) : [empty('אין פעילות עדיין.')]));
  } catch (e) { pane.replaceChildren(empty(e.message)); }
}

// ---------- codes ----------
let codesFilter = 'all';
async function loadCodes() {
  const pane = $('#pane-codes');
  pane.replaceChildren(empty('טוען…'));
  try {
    const { codes } = await api('/codes');
    const amount = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'למשל 500' });
    const count = h('input', { type: 'text', inputmode: 'numeric', value: '1' });
    const out = h('textarea', { class: 'codes-out', readonly: true });
    const outBox = h('div', { class: 'panel', hidden: true },
      h('h3', {}, 'הקודים שנוצרו'), out,
      h('div', {}, h('button', { class: 'btn', onclick: () => copyText(out.value) }, 'העתק הכל')));
    const create = h('button', { class: 'btn' }, 'צור קודים');
    create.addEventListener('click', async () => {
      create.disabled = true;
      try {
        const r = await api('/codes', { method: 'POST', body: { amount: amount.value, count: count.value } });
        out.value = r.codes.join('\n'); outBox.hidden = false;
        toast(`נוצרו ${r.codes.length} קודים`, 'good');
        refreshList();
      } catch (e) { toast(e.message, 'bad'); } finally { create.disabled = false; }
    });

    const used = codes.filter((c) => c.usedBy).length;
    const filter = h('select', {}, [['all', 'כל הקודים'], ['unused', 'פנויים'], ['used', 'מומשו']].map(([v, t]) => h('option', { value: v }, t)));
    filter.value = codesFilter;
    const list = h('div', { class: 'list' });
    function refreshList() {
      codesFilter = filter.value;
      const rows = codes.filter((c) => codesFilter === 'all' || (codesFilter === 'used') === !!c.usedBy);
      list.replaceChildren(...(rows.length ? rows.map((c) => h('div', { class: 'row plain' },
        h('div', { class: 'who' },
          h('div', { class: 'n' }, h('span', { class: 'code-text' }, c.code),
            h('span', { class: 'tag ok' }, `${fmtNum(c.amount)} ${me.currency}`),
            h('span', { class: c.usedBy ? 'tag used' : 'tag warn' }, c.usedBy ? 'מומש' : 'פנוי')),
          h('div', { class: 'm' }, c.usedBy
            ? `מומש ע״י ${c.usedBy.name} (${c.usedBy.id}) · ${fmtDateTime(c.usedAt)}`
            : `נוצר ${fmtDateTime(c.createdAt)} ע״י ${c.createdBy}`)),
        h('div', { class: 'acts' },
          h('button', { class: 'btn ghost sm', onclick: () => copyText(c.code) }, 'העתק'),
          c.usedBy ? null : h('button', { class: 'btn ban sm', onclick: () => delCode(c) }, 'מחק')))) : [empty('אין קודים להצגה.')]));
    }
    filter.addEventListener('change', refreshList);
    refreshList();

    pane.replaceChildren(
      h('div', { class: 'panel' },
        h('h3', {}, 'יצירת קודים'),
        h('p', { class: 'hint' }, 'מגדירים רק כמה ' + me.currency + ' שווה כל קוד. הקוד עצמו נוצר אוטומטית על ידי המערכת, וכל קוד אפשר לממש פעם אחת בלבד.'),
        h('div', { class: 'inline' },
          h('label', { style: 'flex:1;min-width:160px' }, 'כמות ' + me.currency + ' לקוד', amount),
          h('label', { style: 'width:140px' }, 'כמה קודים (עד 50)', count), create)),
      outBox,
      h('div', { class: 'toolbar', style: 'align-items:center' }, filter, h('span', { class: 'save-state' }, `${codes.length} קודים · ${used} מומשו · ${codes.length - used} פנויים`)),
      list);
  } catch (e) { pane.replaceChildren(empty(e.message)); }
}
async function delCode(c) {
  if (!confirm(`למחוק את הקוד ${c.code}?`)) return;
  try { await api('/codes/delete', { method: 'POST', body: { id: c.id } }); toast('הקוד נמחק', 'good'); loadCodes(); }
  catch (e) { toast(e.message, 'bad'); }
}

Object.assign(loaders, { shop: loadShop, points: loadPoints, codes: loadCodes });
