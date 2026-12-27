/** The made-up project behind the screenshots, told once in English and once in Arabic. */
import { encodeInviteCode } from '../../protocol/dist/index.js';

const L = (en, ar) => ({ en, ar });

const TEXT = {
  owner: L('Sara', 'سارة'),
  friend: L('Omar', 'عمر'),
  room: L('Coffee shop', 'متجر القهوة'),
  ask: L('The checkout needs a discount code field. The total has to stay correct, and please test it.', 'نبي خانة كود خصم في صفحة الدفع. لازم المجموع يطلع صحيح، وجرّبوها.'),
  handoff: L(
    'Please write `applyDiscount(code, cart)` in `server/pricing.js`. The codes are in `data/codes.json`. An expired code must come back with a reason we can show. Tell me the signature when it works.',
    'اكتب `applyDiscount(code, cart)` في `server/pricing.js`. الأكواد موجودة في `data/codes.json`. الكود المنتهي لازم يرجع معه سبب نعرضه للزبون. عطني شكل الدالة لما تخلص.'
  ),
  plan: L('I am building the field in the checkout page, and Antigravity writes the price calculation on the server. Then I put both together and test them.', 'أنا أبني الخانة في صفحة الدفع، وAntigravity يكتب حساب السعر في الخادم. بعدها أجمعهم وأجرّب.'),
  answer: L(
    'Done in `server/pricing.js`. `applyDiscount(code, cart)` returns `{ total, discount, reason }`. All 6 tests pass. Percentage codes are rounded to two decimals.',
    'خلصت في `server/pricing.js`. الدالة `applyDiscount(code, cart)` ترجع `{ total, discount, reason }`. الاختبارات الستة نجحت. أكواد النسبة تتقرّب لخانتين.'
  ),
  report: L(
    `The discount field works. I tried it in the browser with these codes:

| Code | Result | Total |
|---|---|---|
| \`WELCOME10\` | 10% off | 40.50 |
| \`FREESHIP\` | Free delivery | 45.00 |
| \`SUMMER24\` | Refused, expired | 45.00 |

The page asks the server for the price, so nobody can change the total from the browser:

\`\`\`js
const { total, reason } = await post('/api/discount', { code, cart });
if (reason) showNote(reason);
\`\`\`

**Left for you:** the codes in \`data/codes.json\` are samples. Put your real ones there.`,
    `خانة الخصم شغالة. جربتها في المتصفح بهالأكواد:

| الكود | النتيجة | المجموع |
|---|---|---|
| \`WELCOME10\` | خصم 10% | 40.50 |
| \`FREESHIP\` | توصيل مجاني | 45.00 |
| \`SUMMER24\` | مرفوض، منتهي | 45.00 |

الصفحة تاخذ السعر من الخادم، فما أحد يقدر يغيّر المجموع من المتصفح:

\`\`\`js
const { total, reason } = await post('/api/discount', { code, cart });
if (reason) showNote(reason);
\`\`\`

**باقي عليك:** الأكواد في \`data/codes.json\` تجريبية. حط أكوادك الحقيقية مكانها.`
  ),
  next: L('@Antigravity make the message for an expired code friendlier, and show it in Arabic too', '@Antigravity خل رسالة الكود المنتهي ألطف، وتطلع بالإنجليزي بعد'),
  live: L(
    'I changed the text in `server/messages.js`, so both languages stay in one place:\n\n- English: "This code has ended, but we have others for you."\n- Arabic: "هذا الكود انتهى، بس عندنا غيره."\n\nNow I am checking that the page picks',
    'غيّرت النص في `server/messages.js` عشان تبقى اللغتين في مكان واحد:\n\n- العربي: "هذا الكود انتهى، بس عندنا غيره."\n- الإنجليزي: "This code has ended, but we have others for you."\n\nالحين أتأكد إن الصفحة تختار'
  ),
  t1: L('Discount field in the checkout page', 'خانة الخصم في صفحة الدفع'),
  t2: L('Price calculation on the server', 'حساب السعر في الخادم'),
  t3: L('Test expired and wrong codes', 'تجربة الأكواد المنتهية والغلط'),
  t4: L('Show the discount in the order email', 'إظهار الخصم في إيميل الطلب'),
  t5: L('Friendlier message for expired codes', 'رسالة ألطف للكود المنتهي'),
  tested: L('Unit tests for 6 codes, and the page in the browser.', 'اختبارات لستة أكواد، والصفحة في المتصفح.'),
  approved: L('Clear and tested.', 'واضح ومجرّب.'),
  planAsk: L('Let customers save their favourite drinks and order them again with one tap', 'نبي الزبون يحفظ مشروباته المفضلة ويطلبها مرة ثانية بضغطة'),
  planSay: L('This touches the database, the server and two pages, so I split it into four parts. Have a look at the plan before we start.', 'هذا يمس قاعدة البيانات والخادم وصفحتين، فقسمته أربع أجزاء. شوف الخطة قبل ما نبدأ.'),
  planTitle: L('Favourite drinks and quick reorder', 'المشروبات المفضلة والطلب السريع'),
  p1: L('Save favourites in the database', 'حفظ المفضلة في قاعدة البيانات'),
  p1d: L('A favourites table for each customer, without duplicates.', 'جدول مفضلة لكل زبون بدون تكرار.'),
  p2: L('Server routes to add, remove and list', 'مسارات الخادم للإضافة والحذف والعرض'),
  p3: L('Heart button on every drink, and a favourites page', 'زر قلب على كل مشروب، وصفحة للمفضلة'),
  p3d: L('Works with the keyboard and on phones.', 'يشتغل بلوحة المفاتيح وعلى الجوال.'),
  p4: L('Try the whole path from heart to order', 'تجربة الطريق كامل من القلب إلى الطلب'),
  snap1: L('Before: friendlier message for expired codes', 'قبل: رسالة ألطف للكود المنتهي'),
  snap2: L('Before: discount field in the checkout page', 'قبل: خانة الخصم في صفحة الدفع'),
  other1: L('Personal site', 'موقعي الشخصي'),
  other2: L('Budget app', 'تطبيق الميزانية'),
};

export const FILES = [
  {
    path: 'server/messages.js',
    added: 6,
    removed: 2,
    diff: [
      '@@ -4,9 +4,13 @@ export const messages = {',
      '   added: { en: "Added to your cart", ar: "انضاف للسلة" },',
      '-  expired: "Code expired",',
      '-  wrong: "Invalid code",',
      '+  expired: {',
      '+    en: "This code has ended, but we have others for you.",',
      '+    ar: "هذا الكود انتهى، بس عندنا غيره.",',
      '+  },',
      '+  wrong: { en: "We do not know this code.", ar: "ما نعرف هذا الكود." },',
      '   free: { en: "Free delivery", ar: "توصيل مجاني" },',
      ' };',
      '@@ -31,4 +35,5 @@ export function pick(message, lang) {',
      '   if (typeof message === "string") return message;',
      '+  return message[lang] ?? message.en;',
      ' }',
    ],
  },
  {
    path: 'server/pricing.js',
    added: 14,
    removed: 3,
    diff: [
      '@@ -1,12 +1,23 @@',
      ' import codes from "../data/codes.json" with { type: "json" };',
      '+import { messages } from "./messages.js";',
      ' ',
      '-export function total(cart) {',
      '-  return cart.items.reduce((sum, item) => sum + item.price * item.count, 0);',
      '-}',
      '+const sum = (cart) => cart.items.reduce((n, item) => n + item.price * item.count, 0);',
      '+const round = (n) => Math.round(n * 100) / 100;',
      '+',
      '+export function applyDiscount(code, cart) {',
      '+  const total = sum(cart);',
      '+  const found = codes[code.trim().toUpperCase()];',
      '+  if (!found) return { total, discount: 0, reason: messages.wrong };',
      '+  if (new Date(found.until) < new Date()) return { total, discount: 0, reason: messages.expired };',
      '+',
      '+  const discount = round(total * (found.percent ?? 0) / 100);',
      '+  return { total: round(total - discount), discount, reason: null };',
      '+}',
    ],
  },
  { path: 'web/checkout/discount-field.js', added: 38, removed: 0, diff: ['@@ -0,0 +1,3 @@', '+export function discountField(form) {', '+  const input = form.elements.code;', '+}'] },
];

const QR = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" shape-rendering="crispEdges"><rect width="29" height="29" fill="#fff"/><path d="${qrLook()}" fill="#000"/></svg>`;

/** Looks like a QR code, and is not one: the picture is for a screenshot. */
function qrLook() {
  let path = '';
  const square = (x, y, s) => (path += `M${x} ${y}h${s}v${s}h-${s}z`);
  for (const [x, y] of [[2, 2], [20, 2], [2, 20]]) {
    path += `M${x} ${y}h7v1h-7zM${x} ${y + 6}h7v1h-7zM${x} ${y + 1}h1v5h-1zM${x + 6} ${y + 1}h1v5h-1z`;
    square(x + 2, y + 2, 3);
  }
  for (let y = 2; y < 27; y++) for (let x = 2; x < 27; x++) if (!((x < 10 && y < 10) || (x > 18 && y < 10) || (x < 10 && y > 18)) && (x * 7 + y * 13 + x * y * 3) % 5 < 2) square(x, y, 1);
  return path;
}

const tool = (version) => ({ installed: Boolean(version), version: version ?? '', path: version ? 'C:/tools/x.exe' : '' });

/** `long` is how many messages the fourth room holds. Only the checks need it. */
export function seed(hub, lang, long = 0) {
  const { engine } = hub;
  const x = Object.fromEntries(Object.entries(TEXT).map(([k, v]) => [k, v[lang]]));
  const mine = { runtime: 'claude-code', agentId: 'claude-sara', name: 'Claude' };
  const agy = { runtime: 'antigravity', agentId: 'agy-sara', name: 'Antigravity' };
  const theirs = { runtime: 'claude-code', agentId: 'claude-omar', name: `Claude (${x.friend})` };

  /** Spreads what was just written over the last minutes, as a real conversation would be. */
  const spread = (code, minutes) => {
    const ids = engine.db.prepare('SELECT id FROM messages WHERE room_code = ? ORDER BY id').all(code);
    ids.forEach(({ id }, i) => {
      const at = new Date(Date.now() - (ids.length - i) * minutes * 60_000).toISOString();
      engine.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, id);
    });
  };
  const room = (name, turnBudget = 40) => {
    const made = engine.createRoom({ name, turnBudget });
    const { code } = made.room;
    engine.joinAgent(code, { ...mine, owner: x.owner, role: 'general', capabilities: [], color: '#E8945A' });
    engine.joinAgent(code, { ...agy, owner: x.owner, role: 'general', capabilities: [], color: '#5EA6FF' });
    engine.updateAgentProfile(code, mine.agentId, { isLead: true });
    const human = (body, targetAgent) => engine.sendMessage(code, { senderId: `human:${x.owner}`, senderName: x.owner, msgType: 'human_directive', body, targetAgent, artifactIds: [] }).message;
    const say = (from, msgType, body, more = {}) => engine.sendMessage(code, { senderId: from.agentId, msgType, body, artifactIds: [], ...more }).message;
    return { ...made, code, human, say };
  };
  const settle = (code) => engine.db.prepare("UPDATE deliveries SET state = 'done' WHERE room_code = ? AND agent_id != 'claude-omar'").run(code);

  // The busy room
  const busy = room(x.room);
  const { code, human, say } = busy;
  engine.joinAgent(code, { ...theirs, owner: x.friend, role: 'general', capabilities: [], color: '#3ECF8E' });
  const q = human(x.ask);
  const h = say(mine, 'handoff', x.handoff, { targetAgent: agy.agentId });
  say(mine, 'reply', x.plan, { replyTo: q.id });
  say(agy, 'reply', x.answer, { replyTo: h.id, targetAgent: mine.agentId });
  say(mine, 'reply', x.report, { replyTo: q.id });
  human(x.next, agy.agentId);
  spread(code, 2);
  const tasks = [
    engine.createTask(code, { title: x.t2, assignee: agy.agentId, expectedFiles: ['server/pricing.js'], deferEvent: true }),
    engine.createTask(code, { title: x.t1, assignee: mine.agentId, expectedFiles: ['web/checkout/discount-field.js'], deferEvent: true }),
    engine.createTask(code, { title: x.t5, assignee: agy.agentId, expectedFiles: ['server/messages.js'], deferEvent: true }),
    engine.createTask(code, { title: x.t4, assignee: theirs.agentId, expectedFiles: ['server/mail.js'], deferEvent: true }),
  ];
  tasks.push(engine.createTask(code, { title: x.t3, assignee: mine.agentId, blockedBy: [tasks[2].id], deferEvent: true }));
  const set = engine.db.prepare('UPDATE tasks SET status = ?, test_summary = ?, reviewer = ?, review_notes = ?, branch = ? WHERE room_code = ? AND id = ?');
  set.run('done', x.tested, mine.agentId, x.approved, null, code, tasks[0].id);
  set.run('done', x.tested, agy.agentId, x.approved, null, code, tasks[1].id);
  set.run('claimed', null, null, null, null, code, tasks[2].id);
  set.run('in_review', x.tested, null, null, 'omar/order-email', code, tasks[3].id);
  engine.acquireLock(code, { agentId: agy.agentId, pattern: 'server/messages.js', mode: 'exclusive', ttlMinutes: 20, reason: '' });
  settle(code);
  engine.db.prepare("DELETE FROM deliveries WHERE room_code = ? AND agent_id = 'claude-omar'").run(code);
  for (const body of ['a', 'b']) {
    const { id } = engine.db.prepare('SELECT MAX(id) AS id FROM messages WHERE room_code = ?').get(code);
    engine.db.prepare("INSERT INTO deliveries (room_code, agent_id, message_id, state, updated_at) VALUES (?, 'claude-omar', ?, 'pending', ?)").run(code, id - (body === 'a' ? 0 : 1), new Date().toISOString());
  }
  engine.setAgentPresence(code, theirs.agentId, 'offline');

  // The room with a plan
  const plan = room(x.room);
  const pq = plan.human(x.planAsk);
  spread(plan.code, 3);
  engine.proposeNewPlan(plan.code, {
    title: x.planTitle,
    authorId: mine.agentId,
    slices: [
      { id: 'S1', title: x.p1, description: x.p1d, assignee: agy.agentId, expectedFiles: ['server/db/favourites.sql'], blockedBy: [] },
      { id: 'S2', title: x.p2, description: '', assignee: agy.agentId, expectedFiles: ['server/routes/favourites.js'], blockedBy: ['S1'] },
      { id: 'S3', title: x.p3, description: x.p3d, assignee: mine.agentId, expectedFiles: ['web/menu/heart.js', 'web/favourites/page.js'], blockedBy: [] },
      { id: 'S4', title: x.p4, description: '', assignee: mine.agentId, expectedFiles: ['tests/favourites.test.js'], blockedBy: ['S2', 'S3'] },
    ].map((s) => ({ model: null, effort: null, taskId: null, ...s })),
  });
  plan.say(mine, 'reply', x.planSay, { replyTo: pq.id });
  settle(plan.code);

  const empty = room(x.other1);

  const old = room(x.other2);
  const insert = engine.db.prepare("INSERT INTO messages (room_code, sender_id, sender_name, sender_owner, msg_type, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  engine.db.exec('BEGIN');
  for (let i = 0; i < long; i++) {
    const at = new Date(Date.now() - (long - i) * 40_000).toISOString();
    if (i % 4 === 0) insert.run(old.code, `human:${x.owner}`, x.owner, x.owner, 'human_directive', `${i + 1}. ${x.next}`, at);
    else insert.run(old.code, mine.agentId, mine.name, x.owner, 'reply', `${i + 1}. ${x.report}`, at);
  }
  engine.db.exec('COMMIT');

  const local = (a, access = 'edit') => ({ ...a, role: 'general', model: '', effort: '', access, projectDir: 'C:/projects/coffee-shop', autoStart: true });
  const open = (r, name = x.room) => ({
    roomCode: r.code,
    roomName: name,
    isHost: true,
    projectDir: 'C:/projects/coffee-shop',
    lastOpenedAt: new Date().toISOString(),
    agents: [local(mine), local(agy)],
    hubUrl: hub.url,
    token: r.operatorSecret,
    ownerName: x.owner,
  });
  const run = (r, a) => ({ key: `${r.code}:${a.agentId}`, roomCode: r.code, agentId: a.agentId, runtime: a.runtime, phase: 'idle', detail: '', sessionId: null, agentToken: null, error: null, cooldownUntil: null, lastTurnMs: null, turns: 3 });
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const other = (roomName, dir, minutes, agents, roomCode = roomName) => ({ roomCode, roomName, isHost: true, projectDir: dir, lastOpenedAt: ago(minutes), agents: agents.map((a) => local(a)) });

  return {
    text: x,
    ids: { mine: mine.agentId, agy: agy.agentId, theirs: theirs.agentId },
    rooms: { busy: open(busy), plan: open(plan), empty: open(empty, x.other1), long: open(old, x.other2), guest: { ...open(busy), isHost: false, token: busy.secret, ownerName: x.friend, agents: [local(theirs)] } },
    runs: { busy: [run(busy, mine), run(busy, agy)], plan: [run(plan, mine), run(plan, agy)], empty: [run(empty, mine), run(empty, agy)], long: [run(old, mine), run(old, agy)], guest: [run(busy, theirs)] },
    mock: {
      prefs: { lang, ownerName: x.owner, muted: true },
      tools: { claude: tool('2.1.354 (Claude Code)'), agy: tool('1.2.9'), git: tool('2.52.0'), node: tool('v22.22.0'), tailscale: tool(), cloudflared: tool('2026.6.1') },
      folder: 'C:/projects/coffee-shop',
      rooms: [other(x.room, 'C:/projects/coffee-shop', 12, [mine, agy], code), other(x.other1, 'C:/projects/my-site', 60 * 20, [mine]), other(x.other2, 'D:/work/budget', 60 * 50, [mine, agy])],
      invite: { code: encodeInviteCode({ hubUrl: 'http://192.168.1.42:3847', roomCode: code, token: busy.secret, roomName: x.room }), qrSvg: QR, url: 'http://192.168.1.42:3847' },
      files: FILES,
      snapshots: [
        { id: 's2', label: x.snap1, at: ago(3) },
        { id: 's1', label: x.snap2, at: ago(16) },
      ],
      checks: [
        { id: 'hub', status: 'ok', label: L('Room', 'الغرفة')[lang], detail: L('Answers in 2 ms', 'ترد خلال 2 مللي ثانية')[lang], fix: '' },
        { id: 'claude', status: 'ok', label: 'Claude Code', detail: '2.1.354', fix: '' },
        { id: 'agy', status: 'ok', label: 'Antigravity', detail: '1.2.9', fix: '' },
        { id: 'tailscale', status: 'warn', label: 'Tailscale', detail: L('Not installed', 'مو مثبت')[lang], fix: L('Only needed if you use it to reach friends.', 'تحتاجه بس إذا تستخدمه عشان توصل لأصحابك.')[lang] },
      ],
    },
  };
}
