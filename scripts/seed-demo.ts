/**
 * DEMO data for the preview: invented clients, chats, deals, orders, bookings and ad stats.
 * Never run against production. Wipes CRM tables first.
 *   npm run seed:demo
 */
import { sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema, closeDb } from "../src/lib/db";
import { HOMESTORY_BRAND, DEFAULT_BRAND } from "../src/lib/brand-defaults";
import { ensureDefaultAutomations } from "../src/lib/crm/automations";
import { ymd } from "../src/lib/time";
import { withTx, SYSTEM } from "../src/lib/mutate";
import { createIdea, createExperiment } from "../src/lib/lab/experiments";
import { seedDemoUsers, seedTaskTemplates } from "../src/lib/db/seeds";
import { grantConsent, revokeAllMarketing } from "../src/lib/consent/service";
import { createManual } from "../src/lib/feedback/service";
import { setFeatureFlag } from "../src/lib/auth/flags";
import { importAdRows, type ImportRow } from "../src/lib/ads/import";
import { crawlSite, type CrawlDeps } from "../src/lib/seo/crawl";
import { buildReport } from "../src/lib/content-core/seo-audit-report";
import { seedDemoVideoProject } from "../src/lib/video-editor/demo";

if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO !== "1") {
  console.error("Refusing to seed demo data in production (set ALLOW_DEMO=1 to override).");
  process.exit(1);
}

if (process.env.DEMO_ONCE === "1") {
  const [{ n }] = (await db().execute(sql`select count(*)::int as n from contacts`)) as unknown as { n: number }[];
  if (n > 0) { console.log("demo data already present, skipping"); await closeDb(); process.exit(0); }
}

/** Every demo contact carries this tag; scripts/wipe-demo.ts removes demo data by it. */
const DEMO_TAG = "demo";
const now = Date.now();
const H = 3600_000, D = 24 * H;
const at = (offsetMs: number) => new Date(now + offsetMs);
/** Today at HH:MM Riga. */
const today = (hm: string, dayOffset = 0) => new Date(fromZonedTime(`${ymd(new Date(now + dayOffset * D))}T${hm}:00`, "Europe/Riga"));

const PEOPLE: [string, string, "lv" | "ru" | "en", ("polar" | "homestory")[], string[]][] = [
  ["Laura Bērziņa", "+37126114502", "lv", ["polar"], ["регулярная"]],
  ["Андрей Козлов", "+37129331877", "ru", ["polar"], ["бойцы"]],
  ["Elīna Kalniņa", "+37128402219", "lv", ["homestory"], ["дизайнер"]],
  ["Марина Петрова", "+37125508813", "ru", ["homestory", "polar"], ["vip"]],
  ["Jānis Ozols", "+37122019944", "lv", ["polar"], []],
  ["Ольга Смирнова", "+37126677120", "ru", ["homestory"], []],
  ["Kristaps Liepa", "+37129900451", "lv", ["polar"], ["корпоратив"]],
  ["Ирина Волкова", "+37127745390", "ru", ["homestory"], []],
  ["Anna Jansone", "+37124418806", "lv", ["polar"], []],
  ["Дмитрий Орлов", "+37128116230", "ru", ["polar"], ["регулярная"]],
  ["Sintija Krūmiņa", "+37126093317", "lv", ["homestory"], []],
  ["Mārtiņš Vītols", "+37121157702", "lv", ["polar"], []],
  ["Наталья Белова", "+37129564418", "ru", ["homestory"], ["повторный"]],
  ["Edgars Zariņš", "+37125882013", "lv", ["polar"], []],
  ["Ilze Siliņa", "+37126701594", "lv", ["homestory"], []],
];

async function main() {
  const d = db();
  await d.execute(sql`truncate contacts, conversations, messages, deals, orders, payments, quotes, passes, tasks, activities, reply_templates, campaigns, webhook_events, bookings, ad_insights_daily, task_checklist_items, comments, attachments, subscriptions, notifications, audit_log, domain_events, lab_items, lab_measurements, lab_reports, lab_bindings, ai_runs, feedback, consent_records, waivers, client_links restart identity cascade`);
  const demoUsers = await seedDemoUsers();
  if (demoUsers.length) console.log(`✓ demo users: ${demoUsers.join(", ")}`);
  await seedTaskTemplates();
  await d.insert(schema.brand).values(DEFAULT_BRAND).onConflictDoNothing();
  await d.insert(schema.brand).values(HOMESTORY_BRAND).onConflictDoNothing();
  await ensureDefaultAutomations();

  const ids: string[] = [];
  for (const [i, [name, phone, language, businesses, tags]] of PEOPLE.entries()) {
    const [c] = await d.insert(schema.contacts).values({
      name, phone, language, businesses, tags: [...tags, DEMO_TAG], email: i % 3 === 0 ? `${name.split(" ")[0].toLowerCase().normalize("NFD").replace(/[^a-z]/g, "")}@example.lv` : null,
      igUsername: i % 2 === 0 ? name.split(" ")[0].toLowerCase().normalize("NFD").replace(/[^a-z]/g, "") + "_" + (10 + i) : null,
      source: (["instagram", "whatsapp", "meta_lead", "altegio", "web"] as const)[i % 5],
      address: businesses.includes("homestory") ? ["Brīvības iela 88-12, Rīga", "Kr. Barona iela 41, Rīga", "Jūrmalas gatve 72-5, Rīga", "Piņķi, Rīgas iela 3"][i % 4] : null,
      createdAt: at(-(90 - i * 5) * D), lastActivityAt: at(-i * 5 * H),
    }).returning();
    ids.push(c.id);
  }
  const C = (n: string) => ids[PEOPLE.findIndex((p) => p[0] === n)];

  // ---- consents go through the journal (cache and history together), like in the product
  await withTx(async (tx) => {
    for (const [i, id] of ids.entries()) {
      if (i % 4 === 3) continue;
      await grantConsent(tx, id, { purpose: "marketing_whatsapp", channel: "whatsapp", source: i % 2 ? "form" : "staff", textVersion: "demo", evidence: { demo: true }, actor: SYSTEM });
      if (PEOPLE[i][3].includes("polar") && i % 3 === 0) await grantConsent(tx, id, { purpose: "data_processing", source: "form", textVersion: "demo", evidence: { demo: true }, actor: SYSTEM });
    }
    // One client wrote STOP: all marketing withdrawn, the history shows who and when.
    await revokeAllMarketing(tx, C("Дмитрий Орлов"), { source: "chat", evidence: { demo: true }, actor: { kind: "integration" } });
  });

  // ---- feedback: a happy visit, a low rating that needs a call, a HomeStory order, one that may be published
  await withTx(async (tx) => {
    const rows: [string, "polar" | "homestory", number, string, string[], boolean, number][] = [
      ["Laura Bērziņa", "polar", 5, "Очень понравилось, после купели спала как младенец. Приду ещё.", ["сервис", "самочувствие"], true, 2],
      ["Андрей Козлов", "polar", 2, "Ждали начала 20 минут, вода была прохладной. Демо.", ["ожидание", "вода"], false, 1],
      ["Elīna Kalniņa", "homestory", 4, "Шторы красивые, но привезли на день позже.", ["сроки"], false, 3],
      ["Наталья Белова", "homestory", 5, "Химчистка идеальная, шторы как новые. Спасибо!", ["качество"], true, 5],
    ];
    for (const [name, business, rating, text, tags, publicOk, daysAgo] of rows) {
      const f = await createManual(tx, { business, contactId: C(name), rating, text, tags, publicOk }, SYSTEM);
      await tx.update(schema.feedback).set({ createdAt: at(-daysAgo * D), updatedAt: at(-daysAgo * D) }).where(sql`id = ${f.id}`);
    }
  });

  // ---- conversations
  type M = [dir: "in" | "out" | "note", text: string, minsAgo: number];
  const convs: [string, "polar" | "homestory", "instagram" | "whatsapp" | "telegram" | "email", M[], number][] = [
    ["Ольга Смирнова", "homestory", "instagram", [["in", "Здравствуйте! Нужны шторы в гостиную и спальню, 3 окна. Можно приехать с образцами?", 25], ["in", "Лучше на выходных", 22]], 2],
    ["Jānis Ozols", "polar", "whatsapp", [["in", "Labdien! Vai rīt 18:00 ir brīvs laiks ledus vannai?", 9]], 1],
    ["Марина Петрова", "homestory", "whatsapp", [["out", "Марина, ваши шторы готовы! Когда удобно повесить?", 180], ["in", "Отлично! В четверг после 15:00 подойдёт?", 40]], 1],
    ["Андрей Козлов", "polar", "telegram", [["in", "Привет, можно прийти командой из 6 человек после тренировки?", 300], ["out", "Привет! Да, в будни после 19:00 удобнее всего. Какой день?", 290], ["in", "Среда", 280], ["note", "Корпоратив, предложить пакет на 6 человек", 275]], 0],
    ["Elīna Kalniņa", "homestory", "email", [["in", "Тема: Проект на Kr. Barona\n\nДобрый день, у меня клиент, 8 окон, нужны римские шторы и тюль. Пришлю планировку.", 600]], 1],
    ["Anna Jansone", "polar", "instagram", [["in", "Cik maksā pirmā reize? 🙂", 70]], 1],
    ["Laura Bērziņa", "polar", "whatsapp", [["out", "Laura, ждём вас завтра в 08:00 в Polar. Возьмите полотенце и купальник.", 1500], ["in", "Paldies, būšu!", 1480]], 0],
    ["Ирина Волкова", "homestory", "whatsapp", [["in", "Добрый день, сколько стоит химчистка штор с подкладом, 2 окна по 3 м?", 140]], 1],
  ];
  const convIds: Record<string, string> = {};
  for (const [name, business, channel, msgs, unread] of convs) {
    const last = msgs[msgs.length - 1];
    const lastIn = [...msgs].reverse().find((m) => m[0] === "in");
    const [cv] = await d.insert(schema.conversations).values({
      business, channel, externalId: `demo-${name}`, contactId: C(name), status: unread || last[0] === "in" ? "open" : "closed", unread,
      lastMessageAt: at(-last[2] * 60_000), lastPreview: (last[0] === "out" ? "Вы: " : "") + last[1].slice(0, 120),
      windowEndsAt: lastIn ? at(-lastIn[2] * 60_000 + 24 * H) : null,
      slaDueAt: unread ? at(-lastIn![2] * 60_000 + 15 * 60_000) : null,
    }).returning();
    convIds[name] = cv.id;
    for (const [direction, text, mins] of msgs) await d.insert(schema.messages).values({ conversationId: cv.id, direction, text, createdAt: at(-mins * 60_000), delivery: "delivered" });
  }

  // ---- deals
  const deals: [string, "polar" | "homestory", string, string, number, number, "open" | "won" | "lost", string?][] = [
    ["Ольга Смирнова", "homestory", "Шторы в гостиную и спальню", "hs_sewing:lead", 0, 0, "open"],
    ["Elīna Kalniņa", "homestory", "Проект Kr. Barona: 8 окон", "hs_sewing:measure_set", 2400, 2, "open"],
    ["Sintija Krūmiņa", "homestory", "Римские шторы на кухню", "hs_sewing:quote", 680, 9, "open"],
    ["Ilze Siliņa", "homestory", "Портьеры блэкаут, детская", "hs_sewing:measured", 520, 1, "open"],
    ["Ирина Волкова", "homestory", "Химчистка, 2 окна", "hs_cleaning:request", 90, 0, "open"],
    ["Наталья Белова", "homestory", "Повторная химчистка", "hs_cleaning:estimate", 140, 3, "open"],
    ["Марина Петрова", "homestory", "Тюль и портьеры, 4 окна", "hs_sewing:prepaid", 1850, 12, "won"],
    ["Anna Jansone", "polar", "Первая сессия", "polar_sales:interest", 0, 0, "open"],
    ["Андрей Козлов", "polar", "Команда бойцов, 6 человек", "polar_sales:package_offer", 360, 2, "open"],
    ["Mārtiņš Vītols", "polar", "Пробное посещение", "polar_sales:first_booked", 25, 1, "open"],
    ["Edgars Zariņš", "polar", "Второй визит", "polar_sales:second_visit", 0, 6, "open"],
    ["Kristaps Liepa", "polar", "Купель на дачу", "polar_tubs:consult", 4200, 4, "open"],
    ["Jānis Ozols", "polar", "Абонемент 10 визитов", "polar_sales:package_offer", 180, 20, "open"],
  ];
  const dealIds: Record<string, string> = {};
  for (const [name, business, title, stage, value, days, status] of deals) {
    const [dl] = await d.insert(schema.deals).values({
      business, contactId: C(name), title, stage, value: String(value), status, source: name === "Anna Jansone" || name === "Ирина Волкова" ? "meta_lead" : "instagram",
      stageChangedAt: at(-days * D), createdAt: at(-(days + 3) * D), closedAt: status !== "open" ? at(-days * D) : null,
      campaign: name === "Ирина Волкова" ? "HomeStory | Химчистка | Рига" : name === "Anna Jansone" ? "Polar | Первая сессия" : null,
    }).returning();
    dealIds[name] = dl.id;
  }

  // ---- orders (HomeStory)
  const orders: [string, "cleaning" | "sewing", typeof schema.orders.$inferInsert["stage"], number, number, number, Partial<typeof schema.orders.$inferInsert>][] = [
    ["Марина Петрова", "sewing", "ready", 1850, 925, 2, { items: [{ room: "Гостиная", windows: 2, kind: "Портьеры и тюль", widthCm: 320, heightCm: 270, fabric: "лён, песочный", price: 1100 }, { room: "Спальня", windows: 2, kind: "Блэкаут", widthCm: 210, heightCm: 260, price: 750 }], deliveryAt: today("15:30", 3) }],
    ["Elīna Kalniņa", "sewing", "measure", 0, 0, 1, { measureAt: today("11:00") }],
    ["Наталья Белова", "cleaning", "pickup", 140, 0, 0, { pickupAt: today("14:00"), items: [{ room: "Гостиная", windows: 2, kind: "Портьеры с подкладом" }] }],
    ["Ilze Siliņa", "sewing", "quote", 520, 0, 6, {}],
    ["Ольга Смирнова", "cleaning", "in_work", 120, 0, 4, { items: [{ room: "Спальня", windows: 1, kind: "Тюль" }], dueAt: today("12:00", 2) }],
    ["Sintija Krūmiņa", "cleaning", "delivery", 95, 0, 1, { deliveryAt: today("17:00") }],
    ["Ирина Волкова", "cleaning", "new", 0, 0, 0, {}],
    ["Наталья Белова", "sewing", "in_work", 760, 380, 11, { dueAt: today("12:00", 4) }],
    ["Ilze Siliņa", "cleaning", "done", 110, 110, 5, {}],
  ];
  let num = 1040;
  for (const [name, kind, stage, total, paid, days, extra] of orders) {
    const [c] = await d.select().from(schema.contacts).where(sql`id = ${C(name)}`);
    const [o] = await d.insert(schema.orders).values({
      number: ++num, kind, stage, contactId: c.id, address: c.address ?? "Rīga", total: String(total), paid: String(paid), prepaid: String(paid),
      stageChangedAt: at(-days * D), createdAt: at(-(days + 5) * D), ...extra,
    }).returning();
    // orders.paid/prepaid are derived from the payments journal: record the demo money there too.
    if (paid > 0) await d.insert(schema.payments).values({
      business: "homestory", contactId: c.id, orderId: o.id, amount: String(paid), method: "transfer", kind: "prepay",
      paidAt: at(-days * D), note: "демо", clientKey: `demo:order:${o.number}`,
    });
  }

  // ---- Polar bookings (past 21 days + today + next days)
  const polarPeople = PEOPLE.filter((p) => p[3].includes("polar")).map((p) => p[0]);
  const services = ["Холодная купель + сауна", "Холодная купель", "Сауна", "Дыхание + купель"];
  let bid = 9_000_000;
  for (let day = -21; day <= 2; day++) {
    const count = day === 0 ? 7 : 3 + ((day * 7 + 21) % 4);
    for (let k = 0; k < count; k++) {
      const name = polarPeople[(k * 3 + day + 30) % polarPeople.length];
      if (name === "Edgars Zariņš" || name === "Дмитрий Орлов") continue; // two regulars stopped coming (see below)
      const hour = [8, 10, 12, 17, 18, 19, 20][k % 7];
      const startsAt = today(`${String(hour).padStart(2, "0")}:${k % 2 ? "30" : "00"}`, day);
      const past = startsAt.getTime() < now;
      await d.insert(schema.bookings).values({
        // сегодня и дальше: ручные записи (с кнопками «Пришёл / Перенести»), прошлые изображают импорт из Altegio
        id: day >= 0 ? `m_${crypto.randomUUID()}` : String(++bid), origin: day >= 0 ? "manual" : "altegio", endsAt: day >= 0 ? new Date(startsAt.getTime() + 75 * 60_000) : undefined, startsAt, serviceTitle: services[(k + day + 40) % 4], staffName: "Гид", contactId: C(name),
        isFirstVisit: (name === "Mārtiņš Vītols" && day === 0) || (k === 0 && day % 4 === 0), status: past ? (k === 5 && day === -3 ? "no_show" : "attended") : "booked",
        amount: past ? String([35, 25, 20, 40][(k + day + 40) % 4]) : "0", source: "demo",
      });
    }
  }
  // regulars who stopped coming (risk list)
  for (const [name, daysAgo] of [["Edgars Zariņš", 34], ["Дмитрий Орлов", 41]] as const) {
    for (let v = 0; v < 4; v++) await d.insert(schema.bookings).values({ id: String(++bid), startsAt: at(-(daysAgo + v * 6) * D), serviceTitle: "Холодная купель + сауна", contactId: C(name), status: "attended", amount: "35", source: "demo" });
  }
  await d.execute(sql`update contacts c set visits = s.n, last_visit_at = s.last, ltv = s.sum
    from (select contact_id, count(*) filter (where status='attended') n, max(starts_at) filter (where status='attended') last, coalesce(sum(amount) filter (where status='attended'),0) sum from bookings group by contact_id) s
    where s.contact_id = c.id`);
  await d.execute(sql`update contacts c set ltv = c.ltv + o.paid from (select contact_id, sum(paid) paid from orders group by contact_id) o where o.contact_id = c.id`);

  // ---- tasks
  const tasks: [string, number, string | null, "polar" | "homestory" | null][] = [
    ["Перезвонить Ирине по химчистке", -40 * 60_000, "Ирина Волкова", "homestory"],
    ["Отправить КП Sintija: римские шторы", -1 * D, "Sintija Krūmiņa", "homestory"],
    ["Предложить пакет на 6 человек Андрею", 2 * H, "Андрей Козлов", "polar"],
    ["Подтвердить монтаж у Марины в четверг", 4 * H, "Марина Петрова", "homestory"],
    ["Согласовать сторис на выходные", 6 * H, null, "polar"],
    ["Проверить остатки льняной ткани", 2 * D, null, "homestory"],
    ["Ответ Kristaps по купели: доставка и монтаж", 1 * D, "Kristaps Liepa", "polar"],
  ];
  // Demo staff get their own tasks, so «только свои» is visible right away (wave 0: jobs and rights).
  const staffIds = Object.fromEntries((await d.select({ id: schema.users.id, email: schema.users.email }).from(schema.users)).map((u) => [u.email, u.id]));
  const ASSIGNEE: Record<number, string> = { 3: "master@demo.local", 4: "smm@demo.local", 5: "master@demo.local", 2: "admin@demo.local" };
  for (const [i, [title, off, name, business]] of tasks.entries()) await d.insert(schema.tasks).values({ title, dueAt: at(off), contactId: name ? C(name) : null, dealId: name ? dealIds[name] ?? null : null, business, refKey: `demo:task:${i}`, assigneeId: staffIds[ASSIGNEE[i]] ?? null });

  // ---- activity timeline (so contact pages are not empty)
  for (const [name, business] of [["Марина Петрова", "homestory"], ["Андрей Козлов", "polar"], ["Elīna Kalniņa", "homestory"], ["Laura Bērziņa", "polar"]] as const) {
    await d.insert(schema.activities).values([
      { contactId: C(name), business, kind: "contact", text: "Новый контакт", createdAt: at(-30 * D) },
      { contactId: C(name), business, kind: "deal", text: "Сделка создана", createdAt: at(-20 * D), actor: "Глеб" },
      { contactId: C(name), business, kind: "message", text: "Переписка в " + (business === "polar" ? "Telegram" : "WhatsApp"), createdAt: at(-2 * D) },
    ]);
  }

  // ---- reply templates
  const tpls: [("polar" | "homestory"), string, string][] = [
    ["polar", "Как добраться и что взять", "{имя}, адрес: Jaunā iela 12, Piņķi. Возьмите полотенце, купальник и тапочки. Перед сеансом без алкоголя."],
    ["polar", "Запись", "Записаться можно здесь: https://prc.altegio.me/company/1359921/personal/select-services. Помочь с выбором времени?"],
    ["polar", "Первая сессия", "{имя}, для первого раза советуем сессию с гидом: он покажет дыхание и поможет войти в холод спокойно."],
    ["homestory", "Консультация дизайнера", "{имя}, предлагаем консультацию дизайнера с образцами тканей. Когда вам удобно?"],
    ["homestory", "Нерабочее время", "Спасибо за сообщение! Мы работаем пн–пт с 10:00 до 18:00 и ответим утром. Если срочно: +371 22523399."],
    ["homestory", "Химчистка: что нужно", "{имя}, чтобы рассчитать химчистку, пришлите, пожалуйста, фото штор, количество окон и примерную длину."],
  ];
  for (const [business, title, text] of tpls) await d.insert(schema.replyTemplates).values({ business, title, text });

  // ---- ad stats, 30 days
  const camps: ["polar" | "homestory", string, string, number, number][] = [
    ["polar", "p1", "Polar | Первая сессия", 14, 0.9], ["polar", "p2", "Polar | Корпоративы", 6, 0.25],
    ["homestory", "h1", "HomeStory | Химчистка | Рига", 9, 0.6], ["homestory", "h2", "HomeStory | Пошив штор | Ретаргет", 7, 0.3],
  ];
  for (let i = 1; i <= 30; i++) {
    const day = new Date(Date.parse(`${ymd(new Date(now))}T12:00:00Z`) - i * D).toISOString().slice(0, 10); // calendar days, DST-safe
    for (const [business, id, name, spend, leadsPerDay] of camps) {
      const s = spend * (0.75 + ((i * 7 + id.charCodeAt(1)) % 10) / 20);
      await d.insert(schema.adInsightsDaily).values({
        id: `${day}:${id}`, day, campaignId: id, campaignName: name, business, spend: s.toFixed(2),
        impressions: Math.round(s * 180), reach: Math.round(s * 120), clicks: Math.round(s * 3.2), leads: Math.round(leadsPerDay * (1 + (i % 3) / 2)), messages: i % 4 === 0 ? 1 : 0, raw: { demo: true },
      });
    }
  }

  // ---- one finished broadcast
  await d.insert(schema.campaigns).values({ business: "polar", name: "Новогодние слоты", channel: "whatsapp", segment: { minVisits: 1, demo: true }, text: "{имя}, открыли запись на праздники.", status: "sent", sentAt: at(-6 * D), stats: { recipients: 48, delivered: 46, replied: 9, booked: 6 } });
  // ---- lab: two ideas and two hypotheses (the board is not empty on the demo)
  await withTx(async (tx) => {
    await createIdea(tx, { title: "Сториз с отзывами новичков", body: "Короткие ответы гостей после первой сессии. Демо.", business: "polar" }, SYSTEM);
    await createIdea(tx, { title: "Фото готовых штор в сторис", body: "Показывать результат до и после. Демо.", business: "homestory" }, SYSTEM);
    await createExperiment(tx, { title: "Цены в закреплённых сторис поднимут запись", business: "polar", data: {
      if: "Если опубликуем цены и пакеты в Highlights", then: "то первых визитов из Instagram станет больше", because: "люди не записываются, когда не видят цену",
      metric_key: "polar.first_visits", duration_days: 28, success_rule: { op: "gte", value: 10 },
    } }, SYSTEM);
    await createExperiment(tx, { title: "Напоминание про КП через 2 дня", business: "homestory", data: {
      if: "Если напомнить про КП через 2 дня, а не через 3", then: "то больше клиентов внесёт предоплату", because: "решение остывает за неделю",
      metric_key: "hs.quote_to_prepay", duration_days: 28, success_rule: { op: "gte", value: 0.4 },
    } }, SYSTEM);
  });
  // ---- пакет F: реклама (ручная загрузка, без токена), история действий, SEO-проверка на выдуманном сайте; флаги включены
  await setFeatureFlag("ads.analysis", true);
  await setFeatureFlag("content.seo", true);
  const adRows: ImportRow[] = [];
  for (const [business, camp, ads] of [
    ["polar", "Polar: первый визит", [["pa1", "Видео: новичок в холоде", 4.2, 2], ["pa2", "Фото: интерьер", 3.1, 1], ["pa3", "Отзывы гостей", 2.4, 0]]],
    ["homestory", "HomeStory: замер штор", [["ha1", "До и после: гостиная", 5.0, 2], ["ha2", "Ткани сезона", 3.6, 1]]],
  ] as const) {
    for (let i = 1; i <= 21; i++) {
      const date = new Date(Date.parse(`${ymd(new Date(now))}T12:00:00Z`) - i * D).toISOString().slice(0, 10);
      for (const [adId, adName, spend, leads] of ads) {
        const sp = spend * (0.8 + ((i * 3 + adId.charCodeAt(2)) % 7) / 20);
        adRows.push({ date, campaignId: `demo-${business}`, campaignName: camp, adsetId: `demo-${business}-set`, adId: `demo-${adId}`, adName, creativeName: null, spendCents: Math.round(sp * 100), impressions: Math.round(sp * 190), reach: Math.round(sp * 130), clicks: Math.round(sp * 3.4), purchases: 0, purchaseValueCents: 0, leads: (i + adId.charCodeAt(2)) % 5 < leads + 1 ? 1 : 0, frequency: Math.round((1.4 + (i % 6) / 10) * 10) / 10, currency: "EUR" });
      }
    }
    await importAdRows(adRows.filter((r) => r.campaignId === `demo-${business}`), { business });
  }
  const demoSite: Record<string, string> = {
    "/robots.txt": "User-agent: *\nAllow: /\nSitemap: https://demo-polar.example/sitemap.xml\n",
    "/sitemap.xml": "<urlset><url><loc>https://demo-polar.example/</loc></url><url><loc>https://demo-polar.example/prices</loc></url><url><loc>https://demo-polar.example/about</loc></url></urlset>",
    "/": "<html lang=\"lv\"><head><title>Polar: ledus pirts un aukstuma terapija Rīgā</title><meta name=\"description\" content=\"Aukstuma terapija un ledus pirts Rīgā: pirmā vizīte ar instruktoru, droša elpošana, atjaunošanās pēc treniņa.\"><meta name=\"viewport\" content=\"width=device-width\"></head><body><h1>Polar</h1><a href=\"/prices\">Cenas</a><a href=\"/about\">Par mums</a><img src=\"/a.jpg\"><p>Pirmā vizīte ar instruktoru.</p></body></html>",
    "/prices": "<html lang=\"lv\"><head><title>Cenas</title><meta name=\"viewport\" content=\"width=device-width\"></head><body><h1>Cenas</h1><p>Vienreizēja vizīte, abonements, grupu nodarbības.</p></body></html>",
    "/about": "<html><head><title>Polar: ledus pirts un aukstuma terapija Rīgā</title></head><body><h1>Par mums</h1><h1>Komanda</h1></body></html>",
  };
  const fixture: CrawlDeps = { fetchDocument: async (url) => {
    const path = new URL(url).pathname; const body = demoSite[path];
    return { status: body === undefined ? 404 : 200, finalUrl: url, contentType: path === "/robots.txt" ? "text/plain" : path === "/sitemap.xml" ? "application/xml" : "text/html", body: body ?? "", redirectCount: 0, xRobotsTag: null };
  } };
  const seoResult = await crawlSite("https://demo-polar.example/", { deps: fixture });
  await db().delete(schema.seoAuditRuns).where(sql`url = 'https://demo-polar.example/'`);
  await db().insert(schema.seoAuditRuns).values({ business: "polar", url: "https://demo-polar.example/", status: "done", progress: 100, result: seoResult as never, report: buildReport(seoResult) as never, score: buildReport(seoResult).score, finishedAt: new Date() });
  await db().delete(schema.adsActivity).where(sql`account_id = 'manual' and event_type = 'manual'`);
  await db().insert(schema.adsActivity).values({ business: "polar", accountId: "manual", category: "budget", eventType: "manual", objectType: "campaign", objectId: "demo-polar", objectName: "Polar: первый визит", data: { what: "Бюджет с 8 до 12 € в день (демо)" }, occurredAt: new Date(now - 10 * D) });
  // ---- wave 5 package V: the video editor is on in the demo, with one project (text only: the footage stays in a browser)
  await setFeatureFlag("content.video", true);
  await seedDemoVideoProject();
  console.log(`✓ demo data: ${ids.length} contacts, ${convs.length} chats, ${deals.length} deals, ${orders.length} orders`);
  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
