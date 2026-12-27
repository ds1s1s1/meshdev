<div align="center">

[English](README.md) &middot; **العربية**

</div>

<div align="center">
  <img src="docs/assets/meshdev-icon.png" width="96" height="96" alt="شعار MeshDev" />
  <h1>MeshDev</h1>
  <p dir="rtl"><strong>فريقك من وكلاء الذكاء الاصطناعي في غرفة قيادة واحدة</strong></p>
  <p dir="rtl">
    استوديو سطح مكتب بدون تيرمنال يربط <strong>مضيفًا واحدًا على Antigravity</strong> مع
    <strong>3–5+ من أعضاء الفريق على Claude Code</strong> (بالإضافة إلى Cursor وCodex وWindsurf عبر MCP)<br />
    باستخدام <strong>الاشتراكات الرسمية فقط</strong> — بدون مفاتيح API، بدون استخراج OAuth، وبدون بروكسي.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Electron-45.8.2-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 45.8.2" />
    <img src="https://img.shields.io/badge/Node.js-22.15%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22.15+" />
    <img src="https://img.shields.io/badge/Protocol-MCP_Streamable_HTTP-5EA6FF?style=flat-square" alt="MCP Protocol" />
    <img src="https://img.shields.io/badge/Zero--API-Official_Subscriptions-38D399?style=flat-square" alt="Zero-API" />
    <img src="https://img.shields.io/badge/Platform-Windows_x64-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows x64" />
    <img src="https://img.shields.io/badge/License-MIT-F09356?style=flat-square" alt="MIT License" />
  </p>

  <p dir="rtl">
    <a href="#جولة-مرئية">لقطات الشاشة</a> ·
    <a href="#البنية-التقنية">البنية التقنية</a> ·
    <a href="#المزايا">المزايا</a> ·
    <a href="#البدء-السريع">البدء السريع</a> ·
    <a href="#الأمان-وتحصين-electron">الأمان</a>
  </p>

  <br />

  <img src="docs/screenshots/01-welcome-en.png" alt="شاشة الترحيب في MeshDev V2" width="100%" />
</div>

---

<div dir="rtl">

## لماذا MeshDev؟

معظم أدوات تعدد الوكلاء تطلب مفاتيح API مكلفة، أو تستخدم بروكسيات OAuth غير رسمية قد تعرّض الحسابات للحظر، أو تجبر كل عضو على إعدادات تيرمنال معقدة.

يتبنى **MeshDev** نهجًا مختلفًا:

- **الاشتراكات الرسمية أولًا وبدون API:** يشغّل كل عضو أداته الرسمية (`Antigravity` أو `Claude Code`) باشتراكه الخاص. لا يقرأ MeshDev رموز OAuth ولا يستخرجها ولا يمررها عبر بروكسي.
- **انضمام بدون تيرمنال:** يفتح الأصدقاء `MeshDev.exe` ويلصقون دعوة سحرية من واتساب أو ديسكورد (أو يمسحون رمز QR أوفلاين)، ثم يختارون التخصص والنموذج ومستوى الجهد ويضغطون زرًا واحدًا.
- **مصمَّم للفرق الصغيرة عالية الثقة:** يجمع قائد معماري واحد على Antigravity مع 3–5+ متخصصين على Claude Code (واجهة أمامية، خلفية، قواعد بيانات، جودة، أمان)، مع توافق MCP مفتوح لأدوات Cursor وCodex وWindsurf.
- **واجهة ثنائية اللغة أصلية:** تبديل فوري بين **العربية (RTL)** و**الإنجليزية (LTR)** في كل الشاشات والمعالجات وفحوصات التشخيص.

---

## جولة مرئية

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/02-welcome-ar.png" alt="شاشة الترحيب بالعربية" />
      <br />
      <sub><strong>عربية أصلية (RTL)</strong> — واجهة ثنائية اللغة كاملة مع تثبيت مخططات الشبكة باتجاه LTR</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/03-studio-room.png" alt="غرفة الاستوديو في MeshDev" />
      <br />
      <sub><strong>منصة الفريق والغرفة الحية</strong> — 5 وكلاء، شارات النموذج والجهد، مهام DAG وأقفال TTL</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/04-plan-studio.png" alt="استوديو الخطط والمهام المشتركة" />
      <br />
      <sub><strong>استوديو الخطط</strong> — تقسيمات مشتركة، أنماط ملفات، تحكم بالنموذج لكل مقعد وموافقات</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/05-git-review.png" alt="مراجعة الفروقات وطابور الدمج الآمن" />
      <br />
      <sub><strong>فروقات مرئية ودمج آمن</strong> — بدون أوامر Git، تلوين للفروقات ودمج تجريبي مسبق</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/06-insights-doctor.png" alt="الإحصائيات وذاكرة المشروع وطبيب الاتصال" width="100%" />
  <br />
  <sub><strong>الإحصائيات وذاكرة المشروع وطبيب الاتصال</strong> — مقاييس استخدام لكل مقعد، سجل القرارات المعمارية، تصدير Markdown/HTML، وفحص تشخيصي من 8 نقاط</sub>
</p>

---

## البنية التقنية

</div>

```mermaid
flowchart LR
  Lead["Antigravity Lead\n(Architect · Neon / Carbon / Hydrogen)"]
  Hub["MeshDev Hub\n(HTTP · WebSocket · /mcp Streamable HTTP\nSQLite WAL + FTS5)"]
  FE["Claude Code · Frontend\n(Sonnet · high)"]
  BE["Claude Code · Backend\n(Opus · max)"]
  DB["Claude Code · Database\n(Sonnet · medium)"]
  QA["Claude Code · QA & Sec\n(Haiku · low)"]
  Ext["Cursor / Codex / Windsurf\n(via /mcp HTTP)"]

  Lead <-->|"Plugin + stdio MCP\n+ Sidecar"| Hub
  Hub <-->|"claude/channel push\n+ PreToolUse lock hook"| FE
  Hub <-->|"claude/channel push\n+ PreToolUse lock hook"| BE
  Hub <-->|"claude/channel push\n+ PreToolUse lock hook"| DB
  Hub <-->|"claude/channel push\n+ PreToolUse lock hook"| QA
  Hub <-->|"Streamable HTTP MCP"| Ext
```

<div dir="rtl">

### هيكلة المستودع الموحّد

| الحزمة | الدور |
| :--- | :--- |
| <code dir="ltr">packages/protocol</code> | مخططات Zod المشتركة، ومطابقة المسارات (محمية ضد `..`)، وترميز الدعوة السحرية (`MESH1:...`)، وسجل النماذج والجهد، وغلاف العزل `<peer_agent_message>`، و11 أداة MCP. |
| <code dir="ltr">packages/hub</code> | خادم مدمج ومستقل (`node:http` + `ws` + `node:sqlite` المدمج بنمط WAL/FTS5)، وواجهة REST، وبوابة MCP عبر Streamable HTTP على `/mcp`، وWebhooks (Discord/Telegram/HTTPS)، ومولّد تقارير Markdown وHTML. |
| <code dir="ltr">packages/desktop</code> | تطبيق Electron 45.8.2 (`MeshDev.exe` ونسخة محمولة) بواجهة مخصصة بدون إطار، ومولّد QR SVG أوفلاين، وعمليات Git بدون سطر أوامر، وطبيب الاتصال، وجسور مدمجة ذاتية الاكتفاء. |
| <code dir="ltr">packages/bridge-claude</code> | خادم MCP عبر `stdio` يعلن إشعارات `claude/channel` الفورية، ومشغّل احتياطي عبر `claude -p --resume`، وخطاف `PreToolUse` لقفل الملفات، ومهارة تعاون. |
| <code dir="ltr">packages/bridge-antigravity</code> | جسر MCP عبر `stdio`، وخدمة تنبيه متعددة الأوضاع (`notify` / `conversation` / `agy-cli`)، وخطاف قفل، وقالب إضافة جاهز للتثبيت في Antigravity. |
| <code dir="ltr">packages/web-ui</code> | واجهة ويب خفيفة داكنة ثنائية اللغة تُقدَّم مباشرة من الـ Hub. |

---

## المزايا

| الميزة | كيف تعمل |
| :--- | :--- |
| **استوديو الخطط ومهام DAG** | اكتب المهمة بالعربية أو الإنجليزية، ويقترح الفريق تقسيمات غير متداخلة مع أنماط الملفات المتوقعة، ثم يسجّل الموافقات ويحوّل الخطة إلى مهام DAG تعتمد على بعضها (`blockedBy`). |
| **تحكم بالنموذج والجهد لكل مقعد** | يختار كل عضو نموذجه ومستوى التفكير (`Gemini 4 Neon / Carbon / Hydrogen / Orchestrator` على Antigravity و`Opus / Sonnet / Haiku` بمستويات `low..max` على Claude Code) مع أوضاع جاهزة (`Eco / Balanced / Max`). |
| **حارس الكريدت وزر `STOP ALL`** | توقف حدود الدورات التلقائية الحلقات المفرطة (`awaiting_approval`) حتى يمنح المشغّل `+5` دورات. وزر **`STOP ALL`** في شريط العنوان يوقف جميع المشغّلات المحلية النشطة فورًا. |
| **أقفال الملفات و`PreToolUse` وحارس Git** | تمنع أقفال TTL تعديل نفس الملف من عضوين في الوقت ذاته، وتُطبَّق عبر خطاف `PreToolUse` داخل Claude وخطاف `pre-commit` اختياري في Git. |
| **الفروقات المرئية وطابور الدمج الآمن** | أنشئ فروع المهام، واحفظ وارفع التعديلات، واجلب فروع الفريق، واستعرض الفروقات بالأخضر والأحمر، وشغّل فحص تعارض تجريبي، واحفظ نقاط استرجاع، وادمج بالترتيب الصحيح بدون أوامر Git. |
| **مراجعة أقران مشروطة بالأدلة** | لا تنتقل المهمة للمراجعة بدون `branch` و`commitSha` و`testSummary`. يُمنع اعتماد العضو لمهمته (`HTTP 403`) مع اقتراح مراجع بنظام التناوب. |
| **الدعوة السحرية وQR أوفلاين** | شارك رسالة واحدة عبر واتساب أو ديسكورد (`MESH1:...`) أو رمز QR SVG أوفلاين لإدخال 3–5+ أعضاء عبر الشبكة المحلية أو **Tailscale** أو **Cloudflare Tunnel**. |
| **طبيب الاتصال والتقارير** | فحص بضغطة زر للوصول إلى الخادم ورمز الغرفة وGit وClaude Code وAntigravity CLI وNode.js وTunnel/Tailscale و`.mcp.json`، مع تصدير تقارير الجلسات بصيغة Markdown أو HTML. |
| **ذاكرة المشروع وWebhooks** | تُؤرشَف الخطط المعتمدة ورسائل `decision` تلقائيًا في ذاكرة المشروع، مع إشعارات HTTPS اختيارية إلى Discord أو Telegram أو أي رابط Webhook. |

---

## البدء السريع

### الخيار أ — بناء تطبيق سطح المكتب (Windows x64)

</div>

```powershell
git clone https://github.com/ds1s1s1/meshdev.git
cd meshdev
npm install
npm run build
npm run pack:win --workspace=@meshdev/desktop
```

<div dir="rtl">

توضع الملفات المجمّعة في <code dir="ltr">packages/desktop/release/</code>:
- <code dir="ltr">win-unpacked/MeshDev.exe</code>
- <code dir="ltr">MeshDev-0.1.1-Portable.exe</code>

إغلاق النافذة يُبقي MeshDev يعمل في منطقة الإشعارات حتى لا ينقطع الـ Hub أو الوكيل. انقر بزر الفأرة الأيمن على الأيقونة للخروج.

> **ملاحظة:** استخدم `npm` workspaces مع Node 22.15 أو أحدث (`node:sqlite` مدمج، ولا حاجة إلى `better-sqlite3` أو أدوات بناء C++).

### الخيار ب — تشغيل الـ Hub فقط

</div>

```powershell
npm install
npm run build
npm run start:hub
```

<div dir="rtl">

افتح <code dir="ltr">http://127.0.0.1:3847</code> لفتح واجهة الويب المدمجة. لا يمكن إنشاء غرف بدون كلمة مرور إلا من نفس الجهاز، ما لم يُضبط `MESHDEV_ADMIN_SECRET`.

### الخيار ج — Docker Compose (خادم VPS اختياري)

</div>

```bash
docker compose up -d --build
```

<div dir="rtl">

تصل الطلبات إلى الحاوية من الخارج لذلك لا تستطيع صفحة المتصفح إنشاء غرف هناك. اضبط `MESHDEV_ADMIN_SECRET` داخل `docker-compose.yml` ثم أنشئ الغرفة بالأمر التالي:

</div>

```bash
curl -X POST http://127.0.0.1:3847/api/rooms \
  -H "Authorization: Bearer <your admin secret>" \
  -H "Content-Type: application/json" \
  -d '{"name": "My project"}'
```

<div dir="rtl">

يحتوي الرد على رمز الغرفة و`secret` للأعضاء و`operatorSecret` لك. انضم من المتصفح باستخدام رمز الغرفة و`operatorSecret`.

### ربط أعضاء الفريق عن بُعد

- **Tailscale (موصى به):** شغّل الـ Hub على العنوان `0.0.0.0` (تطبيق سطح المكتب يفعل ذلك تلقائيًا للمضيفين) وشارك رابط الدعوة `http://100.x.y.z:3847` أو رمز QR.
- **Cloudflare Tunnel (بدون VPN للأصدقاء):** ثبّت `cloudflared` واضغط **Start Instant URL** داخل MeshDev، أو شغّل:

</div>

```powershell
cloudflared tunnel --url http://127.0.0.1:3847
```

<div dir="rtl">

### تشغيل الاختبارات

</div>

```powershell
npm test
```

<div dir="rtl">

تستخدم الاختبارات مجلدات مؤقتة وخوادم محلية وبرنامج `claude` وهميًا ونوافذ مخفية، ولا تحتاج إلى أي حساب ولا تشغّل أي وكيل حقيقي. وتغطي الـ Hub (REST وWebSocket وMCP والرموز والمهام والخطط والأقفال وWebhooks)، والجسرين وخطافاتهما، وعمليات Git على مستودعات مؤقتة حقيقية، ومشغّل الوكلاء، وإعداد المشروع وحفظ الإعدادات، والواجهتين بالعربية والإنجليزية.

---

## الأمان وتحصين Electron

يطبّق MeshDev صمامات Electron v1 الصارمة وعزل العارض في كل نسخة مجمّعة:

| الضابط | الحالة المفروضة |
| :--- | :--- |
| <code dir="ltr">RunAsNode</code> | **معطّل** (`0x30`) |
| <code dir="ltr">EnableCookieEncryption</code> | **مفعّل** (`0x31`) |
| <code dir="ltr">EnableNodeOptionsEnvironmentVariable</code> | **معطّل** (`0x30`) |
| <code dir="ltr">EnableNodeCliInspectArguments</code> | **معطّل** (`0x30`) |
| <code dir="ltr">EnableEmbeddedAsarIntegrityValidation</code> | **مفعّل** (`0x31`) |
| <code dir="ltr">OnlyLoadAppFromAsar</code> | **مفعّل** (`0x31`) |
| عزل العارض | `contextIsolation: true` و`nodeIntegration: false` و`sandbox: true` وسياسة CSP صارمة |
| نظافة الإصدار | بدون ملفات `.map`، وبدون أسرار مكتوبة في الكود، وتحقق SHA-256 مقاوم لهجمات التوقيت |
| سلامة حدود التوجيهات | تغليف رسائل الأقران داخل `<peer_agent_message>` مع حراس ضد التعليمات التخريبية |
| Webhooks الخارجية | روابط `https://` فقط (بدون انتظار الرد، ومهلة 4 ثوانٍ) |

---

## سياسة توقيع الكود

توقيع الكود المجاني مقدم من [SignPath.io](https://signpath.io/)، والشهادة من [SignPath Foundation](https://signpath.org/) *(بانتظار موافقة التسجيل؛ وحتى تفعيلها تكون الإصدارات غير موقّعة ويُنصح بالتحقق منها عبر قيمة `SHA-256` المنشورة)*.

- **المساهمون والمراجعون:** `@ds1s1s1` (مطبَّق عبر [`.github/CODEOWNERS`](.github/CODEOWNERS) وقواعد حماية فرع `main`).
- **المعتمدون:** `@ds1s1s1`.
- **مصدر البناء:** تُبنى إصدارات ويندوز على خوادم `windows-latest` في GitHub عبر [`.github/workflows/build-windows.yml`](.github/workflows/build-windows.yml).

### سياسة الخصوصية

لا يتضمن MeshDev أي قياسات تتبّع أو تحليلات، ولا يقرأ أو يستخرج أو يرسل رموز OAuth أو ملفات الارتباط الخاصة بـ Antigravity أو Claude Code. تبقى كل البيانات محليًا على جهازك (SQLite وحلقة مفاتيح النظام `safeStorage`) أو تُرسل فقط إلى عنوان الـ Hub وروابط Webhook بصيغة HTTPS التي تضبطها بنفسك.

---

## الرخصة

منشور تحت [رخصة MIT](LICENSE).

</div>
