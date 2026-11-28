// מערכת נקודות: חנות, פרס יומי וקודי מימוש.
// נטען מ-server.js אחרי שה-middleware של ההתחברות כבר רשום, כך שכל הנתיבים כאן מוגנים.
const crypto = require('crypto');
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType, PermissionFlagsBits,
  MessageFlags, ApplicationCommandOptionType,
} = require('discord.js');

module.exports = function initEconomy({ app, client, config, data, save, getGuild, need, needAny, deny, wrap, clean, isId }) {
  // ---------- data ----------
  const ROOMS = ['shop', 'daily', 'claim'];
  const DEFAULT_TITLES = { shop: '🛒 החנות', daily: '🎁 פרס יומי', claim: '🎟️ מימוש קוד' };
  const eco = (data.eco = Object.assign(
    { currency: 'נקודות', rooms: {}, users: {}, items: [], purchases: [], codes: [], ledger: [] },
    data.eco
  ));
  for (const r of ROOMS) eco.rooms[r] = Object.assign({ channelId: null, messageId: null, title: '', description: '' }, eco.rooms[r]);
  if (!eco.rooms.daily.amount) eco.rooms.daily.amount = 100;

  const MAX = 1e9;
  const DAY = 24 * 60 * 60 * 1000;
  const cur = () => eco.currency || 'נקודות';
  const toInt = (v) => { const n = Number(v); return Number.isInteger(n) ? n : NaN; };
  const num = (n) => Number(n).toLocaleString('he-IL');
  const eph = (content) => ({ content, flags: MessageFlags.Ephemeral });
  const rid = () => crypto.randomBytes(5).toString('hex');

  function uRec(id, name) {
    let u = eco.users[id];
    if (!u) u = eco.users[id] = { bal: 0, name: name || id, daily: 0 };
    if (name) u.name = name;
    return u;
  }
  function ledger(e) {
    eco.ledger.unshift(Object.assign({ at: Date.now() }, e));
    if (eco.ledger.length > 300) eco.ledger.length = 300;
  }
  // every balance change goes through here (synchronous, so two clicks can never interleave)
  function change(id, name, delta, type, note, by) {
    const u = uRec(id, name);
    u.bal += delta;
    ledger({ userId: id, name: u.name, delta, type, note: note || '', by: by || null });
    save();
    return u.bal;
  }

  // ---------- codes ----------
  const CODE_ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L to avoid mix-ups
  const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  function genCode() {
    for (;;) {
      const raw = Array.from({ length: 12 }, () => CODE_ALPHA[crypto.randomInt(CODE_ALPHA.length)]).join('');
      const code = raw.match(/.{4}/g).join('-');
      if (!eco.codes.some((c) => c.code === code)) return code;
    }
  }
  const redeemFails = new Map(); // userId -> {n, until}

  // ---------- game logic (shared by buttons and slash commands) ----------
  function doDaily(id, name) {
    const u = uRec(id, name);
    const next = (u.daily || 0) + DAY;
    if (Date.now() < next) return { ok: false, next };
    const amount = eco.rooms.daily.amount;
    u.daily = Date.now();
    const balance = change(id, name, amount, 'daily', '');
    return { ok: true, amount, balance };
  }

  function doRedeem(id, name, raw) {
    const f = redeemFails.get(id) || { n: 0, until: 0 };
    if (f.until > Date.now()) return { error: 'ניסית יותר מדי קודים שגויים. נסה שוב בעוד כמה דקות.' };
    const n = normCode(raw);
    const code = n.length >= 6 ? eco.codes.find((c) => normCode(c.code) === n) : null;
    if (!code) {
      f.n += 1;
      if (f.n >= 5) { f.until = Date.now() + 10 * 60 * 1000; f.n = 0; }
      redeemFails.set(id, f);
      return { error: '❌ הקוד לא נמצא. בדוק שהעתקת אותו נכון.' };
    }
    if (code.usedBy) return { error: '❌ הקוד הזה כבר מומש.' };
    code.usedBy = { id, name };
    code.usedAt = Date.now();
    redeemFails.delete(id);
    const balance = change(id, name, code.amount, 'code', code.code);
    return { ok: true, amount: code.amount, balance };
  }

  // one purchase at a time per user, so a double click can never charge twice
  const buying = new Set();
  async function doBuy(i, itemId) {
    if (buying.has(i.user.id)) return { error: 'הרכישה הקודמת שלך עדיין מתבצעת. המתן רגע.' };
    buying.add(i.user.id);
    try { return await buyInner(i, itemId); } finally { buying.delete(i.user.id); }
  }
  async function buyInner(i, itemId) {
    const id = i.user.id;
    const name = (i.member && i.member.displayName) || i.user.username;
    const it = eco.items.find((x) => x.id === itemId);
    if (!it) return { error: 'הפריט הזה כבר לא קיים בחנות.' };
    if (it.stock != null && it.stock <= 0) return { error: 'הפריט אזל מהמלאי.' };
    const u = uRec(id, name);
    if (u.bal < it.price) return { error: `אין לך מספיק ${cur()}. המחיר: ${num(it.price)}, היתרה שלך: ${num(u.bal)}.` };

    let role = null;
    if (it.roleId) {
      role = i.guild && (i.guild.roles.cache.get(it.roleId) || (await i.guild.roles.fetch(it.roleId).catch(() => null)));
      if (!role) return { error: 'הרול של הפריט הזה לא קיים יותר. פנה למנהל.' };
      if (i.member.roles.cache.has(role.id)) return { error: 'כבר יש לך את הרול הזה.' };
      if (!role.editable) return { error: 'לבוט אין הרשאה לתת את הרול הזה. פנה למנהל.' };
    }

    // reserve the points first, then do the slow part (giving the role); refund if it fails
    u.bal -= it.price;
    if (it.stock != null) it.stock -= 1;
    try {
      if (role) await i.member.roles.add(role, `רכישה בחנות: ${it.name}`);
    } catch (e) {
      u.bal += it.price;
      if (it.stock != null) it.stock += 1;
      console.error('מתן רול בקנייה נכשל', e.message);
      return { error: 'לא הצלחתי לתת את הרול (בדוק שהרול של הבוט גבוה יותר). לא ירדו לך נקודות.' };
    }
    eco.purchases.unshift({
      id: rid(), userId: id, username: name, itemId: it.id, itemName: it.name, price: it.price,
      at: Date.now(), status: role ? 'done' : 'pending', role: role ? role.name : null,
    });
    if (eco.purchases.length > 1000) eco.purchases.length = 1000;
    ledger({ userId: id, name, delta: -it.price, type: 'purchase', note: it.name });
    save();
    scheduleShopRefresh();
    return { ok: true, item: it, balance: u.bal, role };
  }

  // ---------- messages the bot posts in the rooms ----------
  const COLOR = 0x7c8cff;
  const itemValue = (it) => {
    const bits = [];
    if (it.description) bits.push(it.description);
    if (it.roleId) bits.push('🎭 מעניק רול');
    if (it.stock != null) bits.push(it.stock <= 0 ? '❌ אזל מהמלאי' : `📦 נותרו ${num(it.stock)}`);
    return bits.join('\n') || '​';
  };

  function shopPayload() {
    const r = eco.rooms.shop;
    const items = eco.items.slice(0, 25);
    const e = new EmbedBuilder().setColor(COLOR).setTitle((r.title || DEFAULT_TITLES.shop).slice(0, 256));
    e.setDescription([r.description, `בוחרים פריט מהתפריט, מאשרים, והנקודות (**${cur()}**) יורדות מהיתרה. לבדיקת יתרה: הכפתור למטה או \`/points\`.`].filter(Boolean).join('\n\n').slice(0, 4000));
    if (items.length) e.addFields(items.map((it) => ({ name: `${it.name} · ${num(it.price)} ${cur()}`.slice(0, 256), value: itemValue(it).slice(0, 1024) })));
    else e.addFields({ name: 'אין פריטים כרגע', value: 'חזרו בקרוב 🙂' });
    const rows = [];
    if (items.length) {
      rows.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId('eco:shopselect').setPlaceholder('בחר פריט לקנייה…').addOptions(
          items.map((it) => ({
            label: it.name.slice(0, 100), value: it.id,
            description: `${num(it.price)} ${cur()}${it.stock != null && it.stock <= 0 ? ' · אזל' : ''}`.slice(0, 100),
          }))
        )
      ));
    }
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('eco:bal').setLabel('היתרה שלי').setEmoji('💰').setStyle(ButtonStyle.Secondary)
    ));
    return { embeds: [e], components: rows, allowedMentions: { parse: [] } };
  }

  function dailyPayload() {
    const r = eco.rooms.daily;
    const e = new EmbedBuilder().setColor(0x4ade9a).setTitle((r.title || DEFAULT_TITLES.daily).slice(0, 256))
      .setDescription((r.description || 'לחצו על הכפתור כדי לאסוף את הפרס היומי שלכם.').slice(0, 4000))
      .addFields({ name: 'הפרס', value: `**${num(r.amount)}** ${cur()}`, inline: true }, { name: 'כל כמה זמן', value: 'פעם ב-24 שעות', inline: true });
    return {
      embeds: [e], allowedMentions: { parse: [] },
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('eco:daily').setLabel('קבל פרס יומי').setEmoji('🎁').setStyle(ButtonStyle.Success)
      )],
    };
  }

  function claimPayload() {
    const r = eco.rooms.claim;
    const e = new EmbedBuilder().setColor(0xf2b24a).setTitle((r.title || DEFAULT_TITLES.claim).slice(0, 256))
      .setDescription((r.description || `יש לכם קוד? לחצו על הכפתור והקלידו אותו כדי לקבל ${cur()}. כל קוד תקף פעם אחת בלבד.`).slice(0, 4000));
    return {
      embeds: [e], allowedMentions: { parse: [] },
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('eco:redeem').setLabel('מימוש קוד').setEmoji('🎟️').setStyle(ButtonStyle.Primary)
      )],
    };
  }
  const PAYLOADS = { shop: shopPayload, daily: dailyPayload, claim: claimPayload };

  // posts the room message, or edits the existing one
  async function publishRoom(key) {
    const room = eco.rooms[key];
    if (!room.channelId) throw new Error('לא הוגדר חדר');
    const g = await getGuild();
    const ch = await g.channels.fetch(room.channelId).catch(() => null);
    if (!ch || !ch.isTextBased()) throw new Error('החדר לא נמצא');
    const payload = PAYLOADS[key]();
    let msg = room.messageId ? await ch.messages.fetch(room.messageId).catch(() => null) : null;
    if (msg && msg.author.id === client.user.id) await msg.edit(payload);
    else { msg = await ch.send(payload); room.messageId = msg.id; save(); }
  }
  async function publishAll() {
    await Promise.allSettled(ROOMS.filter((k) => eco.rooms[k].channelId).map((k) => publishRoom(k).catch((e) => console.error(`עדכון חדר ${k} נכשל:`, e.message))));
  }
  let shopTimer = null;
  function scheduleShopRefresh() {
    if (!eco.rooms.shop.channelId) return;
    clearTimeout(shopTimer);
    shopTimer = setTimeout(() => publishRoom('shop').catch((e) => console.error('עדכון החנות נכשל:', e.message)), 2000);
  }

  // ---------- slash commands ----------
  client.once('ready', async () => {
    try {
      const g = await getGuild();
      const cmds = [
        { name: 'points', description: 'בדיקת יתרת נקודות', options: [{ name: 'user', description: 'משתמש אחר (לא חובה)', type: ApplicationCommandOptionType.User }] },
        { name: 'top', description: 'טבלת המובילים בנקודות' },
        { name: 'daily', description: 'קבלת הפרס היומי (פעם ב-24 שעות)' },
        { name: 'redeem', description: 'מימוש קוד נקודות', options: [{ name: 'code', description: 'הקוד', type: ApplicationCommandOptionType.String, required: true }] },
      ];
      for (const c of cmds) await g.commands.create(c);
      console.log('✔ פקודות הנקודות רשומות: /points /top /daily /redeem');
    } catch (e) { console.error('רישום פקודות הנקודות נכשל:', e.message); }
  });

  const nameOf = (i) => (i.member && i.member.displayName) || i.user.username;
  const shopSelectedPayload = (it) => ({
    flags: MessageFlags.Ephemeral,
    embeds: [new EmbedBuilder().setColor(COLOR).setTitle(it.name).setDescription(`${itemValue(it)}\n\nמחיר: **${num(it.price)}** ${cur()}`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('eco:buy:' + it.id).setLabel(`אישור רכישה (${num(it.price)} ${cur()})`).setStyle(ButtonStyle.Success)
    )],
  });

  client.on('interactionCreate', async (i) => {
    try {
      if (i.guildId !== String(config.guildId)) return;

      if (i.isChatInputCommand()) {
        if (i.commandName === 'points') {
          const target = i.options.getUser('user') || i.user;
          const bal = (eco.users[target.id] || {}).bal || 0;
          return await i.reply(eph(target.id === i.user.id ? `💰 היתרה שלך: **${num(bal)}** ${cur()}` : `💰 היתרה של **${target.username}**: **${num(bal)}** ${cur()}`));
        }
        if (i.commandName === 'top') {
          const top = Object.values(eco.users).filter((u) => u.bal > 0).sort((a, b) => b.bal - a.bal).slice(0, 10);
          if (!top.length) return await i.reply(eph('עדיין אף אחד לא צבר נקודות.'));
          const medals = ['🥇', '🥈', '🥉'];
          const e = new EmbedBuilder().setColor(COLOR).setTitle(`🏆 מובילים ב${cur()}`)
            .setDescription(top.map((u, n) => `${medals[n] || `**${n + 1}.**`} ${u.name} · **${num(u.bal)}**`).join('\n'));
          return await i.reply({ embeds: [e], allowedMentions: { parse: [] } });
        }
        if (i.commandName === 'daily') {
          const r = doDaily(i.user.id, nameOf(i));
          return await i.reply(eph(r.ok
            ? `🎁 קיבלת **${num(r.amount)}** ${cur()}! היתרה שלך: **${num(r.balance)}**`
            : `⏳ כבר לקחת היום. אפשר שוב <t:${Math.floor(r.next / 1000)}:R>.`));
        }
        if (i.commandName === 'redeem') {
          const r = doRedeem(i.user.id, nameOf(i), i.options.getString('code', true));
          return await i.reply(eph(r.ok ? `✅ מימשת את הקוד וקיבלת **${num(r.amount)}** ${cur()}! היתרה שלך: **${num(r.balance)}**` : r.error));
        }
        return;
      }

      if (i.isStringSelectMenu() && i.customId === 'eco:shopselect') {
        const it = eco.items.find((x) => x.id === i.values[0]);
        await i.update(shopPayload()); // resets the menu so the same item can be picked again
        return await i.followUp(it ? shopSelectedPayload(it) : eph('הפריט הזה כבר לא קיים בחנות.'));
      }

      if (i.isButton()) {
        if (i.customId === 'eco:bal') {
          const bal = (eco.users[i.user.id] || {}).bal || 0;
          return await i.reply(eph(`💰 היתרה שלך: **${num(bal)}** ${cur()}`));
        }
        if (i.customId === 'eco:daily') {
          const r = doDaily(i.user.id, nameOf(i));
          return await i.reply(eph(r.ok
            ? `🎁 קיבלת **${num(r.amount)}** ${cur()}! היתרה שלך: **${num(r.balance)}**`
            : `⏳ כבר לקחת היום. אפשר לקחת שוב <t:${Math.floor(r.next / 1000)}:R>.`));
        }
        if (i.customId === 'eco:redeem') {
          return await i.showModal(
            new ModalBuilder().setCustomId('eco:redeemmodal').setTitle('מימוש קוד').addComponents(
              new ActionRowBuilder().addComponents(
                new TextInputBuilder().setCustomId('code').setLabel('הקוד').setStyle(TextInputStyle.Short)
                  .setMinLength(6).setMaxLength(40).setRequired(true).setPlaceholder('XXXX-XXXX-XXXX')
              )
            )
          );
        }
        if (i.customId.startsWith('eco:buy:')) {
          await i.deferUpdate();
          const r = await doBuy(i, i.customId.slice('eco:buy:'.length));
          const text = r.ok
            ? (r.role
              ? `✅ קנית את **${r.item.name}** וקיבלת את הרול **${r.role.name}**!\nהיתרה: **${num(r.balance)}** ${cur()}`
              : `✅ קנית את **${r.item.name}**! הרכישה נרשמה וצוות השרת יטפל בה בקרוב.\nהיתרה: **${num(r.balance)}** ${cur()}`)
            : r.error;
          return await i.editReply({ content: text, embeds: [], components: [] });
        }
        return;
      }

      if (i.isModalSubmit() && i.customId === 'eco:redeemmodal') {
        const r = doRedeem(i.user.id, nameOf(i), i.fields.getTextInputValue('code'));
        return await i.reply(eph(r.ok ? `✅ מימשת את הקוד וקיבלת **${num(r.amount)}** ${cur()}! היתרה שלך: **${num(r.balance)}**` : r.error));
      }
    } catch (e) {
      console.error('שגיאה בטיפול באינטראקציה של הנקודות', e);
      try { await (i.deferred || i.replied ? i.followUp(eph('משהו השתבש, נסה שוב.')) : i.reply(eph('משהו השתבש, נסה שוב.'))); } catch {}
    }
  });

  // ---------- panel API ----------
  app.get('/api/economy', needAny('shop', 'points'), (req, res) => {
    const rooms = {};
    for (const k of ROOMS) {
      const r = eco.rooms[k];
      rooms[k] = { channelId: r.channelId, published: !!r.messageId, title: r.title, description: r.description, amount: k === 'daily' ? r.amount : undefined };
    }
    res.json({ currency: cur(), rooms });
  });

  app.post('/api/economy/currency', need('points'), wrap(async (req, res) => {
    const name = clean((req.body || {}).name, 20);
    if (!name) return res.status(400).json({ error: 'חובה לתת שם למטבע' });
    eco.currency = name;
    save();
    await publishAll();
    res.json({ ok: true });
  }));

  // create / change / publish a room (shop, daily or claim)
  app.post('/api/economy/room', needAny('shop', 'points'), wrap(async (req, res) => {
    const { room: key, channelId, newName, title, description, amount } = req.body || {};
    if (!ROOMS.includes(key)) return res.status(400).json({ error: 'חדר לא תקין' });
    if (!req.perms.has(key === 'shop' ? 'shop' : 'points')) return deny(res);
    const room = eco.rooms[key];
    const g = await getGuild();

    let amt = room.amount;
    if (key === 'daily') {
      amt = toInt(amount);
      if (!(amt >= 1 && amt <= MAX)) return res.status(400).json({ error: 'סכום הפרס היומי חייב להיות מספר שלם חיובי' });
    }

    let chId = channelId;
    if (chId === '__new') {
      const nm = clean(newName, 100);
      if (!nm) return res.status(400).json({ error: 'כתוב שם לחדר החדש' });
      const me = g.members.me || (await g.members.fetchMe());
      if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) return res.status(403).json({ error: 'לבוט אין הרשאת Manage Channels, אז הוא לא יכול ליצור חדר' });
      const ch = await g.channels.create({
        name: nm, type: ChannelType.GuildText, reason: `נוצר דרך הפאנל: ${req.session.user}`,
        permissionOverwrites: [
          // everyone can read, nobody can type: members interact only through the bot's buttons
          { id: g.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
            deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AddReactions, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads] },
          { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory] },
        ],
      });
      chId = ch.id;
    } else {
      if (!isId(chId)) return res.status(400).json({ error: 'בחר חדר או צור חדר חדש' });
      const ch = await g.channels.fetch(chId).catch(() => null);
      if (!ch || !ch.isTextBased()) return res.status(404).json({ error: 'החדר לא נמצא' });
      const me = g.members.me || (await g.members.fetchMe());
      if (!ch.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]))
        return res.status(403).json({ error: 'לבוט אין הרשאה לכתוב בחדר הזה (צריך View Channel, Send Messages ו-Embed Links)' });
    }

    // moved to another channel: remove the old message
    if (room.channelId && room.channelId !== chId && room.messageId) {
      const old = await g.channels.fetch(room.channelId).catch(() => null);
      const m = old && old.isTextBased() ? await old.messages.fetch(room.messageId).catch(() => null) : null;
      if (m && m.author.id === client.user.id) await m.delete().catch(() => {});
      room.messageId = null;
    }
    Object.assign(room, { channelId: chId, title: clean(title, 100), description: clean(description, 1000) });
    if (key === 'daily') room.amount = amt;
    save();

    try { await publishRoom(key); }
    catch (e) { return res.status(500).json({ error: 'ההגדרות נשמרו אבל הפרסום בחדר נכשל: ' + e.message }); }
    res.json({ ok: true, channelId: chId });
  }));

  // ----- shop items -----
  app.get('/api/shop', need('shop'), (req, res) => {
    const purchases = [...eco.purchases].sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1) || b.at - a.at).slice(0, 200);
    res.json({ items: eco.items, purchases, pending: eco.purchases.filter((p) => p.status === 'pending').length });
  });

  app.post('/api/shop/items', need('shop'), wrap(async (req, res) => {
    const { id, name, description, price, stock, roleId } = req.body || {};
    const nm = clean(name, 80);
    if (!nm) return res.status(400).json({ error: 'חובה לתת שם לפריט' });
    const pr = toInt(price);
    if (!(pr >= 1 && pr <= MAX)) return res.status(400).json({ error: 'המחיר חייב להיות מספר שלם חיובי' });
    let st = null;
    if (stock !== '' && stock != null) {
      st = toInt(stock);
      if (!(st >= 0 && st <= 1e6)) return res.status(400).json({ error: 'המלאי חייב להיות מספר שלם (או ריק ללא הגבלה)' });
    }
    let rl = null;
    if (roleId) {
      if (!isId(roleId)) return res.status(400).json({ error: 'רול לא תקין' });
      const g = await getGuild();
      const role = g.roles.cache.get(roleId) || (await g.roles.fetch(roleId).catch(() => null));
      if (!role || role.id === g.id) return res.status(404).json({ error: 'הרול לא נמצא' });
      if (!role.editable || role.managed) return res.status(403).json({ error: 'לבוט אין הרשאה לתת את הרול הזה (הרול של הבוט חייב להיות גבוה יותר)' });
      rl = role.id;
    }
    const fields = { name: nm, description: clean(description, 100), price: pr, stock: st, roleId: rl };
    if (id) {
      const it = eco.items.find((x) => x.id === id);
      if (!it) return res.status(404).json({ error: 'הפריט לא נמצא' });
      Object.assign(it, fields);
    } else {
      if (eco.items.length >= 25) return res.status(400).json({ error: 'אפשר עד 25 פריטים בחנות' });
      eco.items.push({ id: rid(), ...fields });
    }
    save();
    let published = true;
    if (eco.rooms.shop.channelId) published = await publishRoom('shop').then(() => true, () => false);
    res.json({ ok: true, published });
  }));

  app.post('/api/shop/items/delete', need('shop'), wrap(async (req, res) => {
    const { id } = req.body || {};
    if (!eco.items.some((x) => x.id === id)) return res.status(404).json({ error: 'הפריט לא נמצא' });
    eco.items = eco.items.filter((x) => x.id !== id);
    save();
    let published = true;
    if (eco.rooms.shop.channelId) published = await publishRoom('shop').then(() => true, () => false);
    res.json({ ok: true, published });
  }));

  app.post('/api/shop/purchases/done', need('shop'), (req, res) => {
    const p = eco.purchases.find((x) => x.id === (req.body || {}).id);
    if (!p) return res.status(404).json({ error: 'הרכישה לא נמצאה' });
    p.status = 'done';
    p.doneBy = req.session.user;
    save();
    res.json({ ok: true });
  });

  // ----- points -----
  app.get('/api/points/overview', need('points'), (req, res) => {
    const top = Object.entries(eco.users).filter(([, u]) => u.bal > 0).sort((a, b) => b[1].bal - a[1].bal).slice(0, 25)
      .map(([id, u]) => ({ id, name: u.name, bal: u.bal }));
    res.json({ currency: cur(), top, ledger: eco.ledger.slice(0, 40) });
  });

  app.post('/api/points/adjust', need('points'), wrap(async (req, res) => {
    const { userId, action, amount, reason } = req.body || {};
    if (!isId(userId)) return res.status(400).json({ error: 'מזהה משתמש לא תקין' });
    if (!['add', 'remove', 'set'].includes(action)) return res.status(400).json({ error: 'פעולה לא תקינה' });
    const n = toInt(amount);
    if (!(n >= (action === 'set' ? 0 : 1) && n <= MAX)) return res.status(400).json({ error: 'הכמות חייבת להיות מספר שלם חיובי' });
    const g = await getGuild();
    const m = await g.members.fetch(userId).catch(() => null);
    if (!m) return res.status(404).json({ error: 'המשתמש לא נמצא בשרת' });
    const u = uRec(userId, m.displayName);
    let delta = action === 'add' ? n : action === 'remove' ? -n : n - u.bal;
    if (u.bal + delta < 0) return res.status(400).json({ error: `למשתמש יש רק ${num(u.bal)} ${cur()}, אי אפשר להוריד ${num(n)}` });
    const balance = change(userId, m.displayName, delta, 'adjust', clean(reason, 200), req.session.user);
    res.json({ ok: true, balance });
  }));

  // ----- codes -----
  app.get('/api/codes', need('codes'), (req, res) => res.json({ codes: eco.codes.slice().sort((a, b) => b.createdAt - a.createdAt) }));

  app.post('/api/codes', need('codes'), (req, res) => {
    const { amount, count } = req.body || {};
    const n = toInt(amount);
    if (!(n >= 1 && n <= MAX)) return res.status(400).json({ error: 'הכמות חייבת להיות מספר שלם חיובי' });
    const c = count === '' || count == null ? 1 : toInt(count);
    if (!(c >= 1 && c <= 50)) return res.status(400).json({ error: 'אפשר ליצור בין 1 ל-50 קודים בכל פעם' });
    if (eco.codes.length + c > 5000) return res.status(400).json({ error: 'יש יותר מדי קודים שמורים. מחק קודים ישנים.' });
    const created = Array.from({ length: c }, () => ({
      id: rid(), code: genCode(), amount: n, createdAt: Date.now(), createdBy: req.session.user, usedBy: null, usedAt: null,
    }));
    eco.codes.push(...created);
    save();
    res.json({ ok: true, codes: created.map((x) => x.code) });
  });

  app.post('/api/codes/delete', need('codes'), (req, res) => {
    const c = eco.codes.find((x) => x.id === (req.body || {}).id);
    if (!c) return res.status(404).json({ error: 'הקוד לא נמצא' });
    if (c.usedBy) return res.status(400).json({ error: 'אי אפשר למחוק קוד שכבר מומש (הוא נשמר כהיסטוריה)' });
    eco.codes = eco.codes.filter((x) => x.id !== c.id);
    save();
    res.json({ ok: true });
  });

  return eco;
};
