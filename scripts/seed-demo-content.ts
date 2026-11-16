/**
 * DEMO data of package D (plan, library, trends, knowledge). Idempotent, never touches CRM tables.
 * Switches on the flags content.plan / library / trends / knowledge (the demo shows the package; production keeps them off).
 *   ALLOW_DEMO=1 npx tsx --tsconfig tsconfig.worker.json scripts/seed-demo-content.ts
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema, closeDb } from "../src/lib/db";
import { setFeatureFlag } from "../src/lib/auth/flags";
import { addDaysYmd, mondayOf } from "../src/lib/content/d/pure";
import { ymd, parseRigaLocal } from "../src/lib/time";

if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO !== "1") { console.error("Refusing to seed demo data in production (set ALLOW_DEMO=1)."); process.exit(1); }

for (const k of ["content.plan", "content.library", "content.trends", "content.knowledge"]) await setFeatureFlag(k, true);

const monday = mondayOf(ymd(new Date()));
const IDEAS: [string, "polar" | "homestory", "post" | "carousel" | "reel" | "story", string, number, string | null][] = [
  ["Как проходит первый сеанс: от входа до выхода", "polar", "carousel", "experience", 1, "12:00"],
  ["Дыхание перед купелью: три простых упражнения", "polar", "reel", "education", 3, "18:00"],
  ["Утро в клубе: как мы готовим купели", "polar", "story", "community", 4, "10:00"],
  ["Проект недели: от замера до монтажа", "homestory", "carousel", "results", 2, "12:00"],
  ["Как выбрать ткань для спальни", "homestory", "post", "education", 5, "18:00"],
  ["Идея без даты: вопросы новичков", "polar", "post", "education", -1, null],
];
const have = await db().select({ t: schema.contentIdeas.title }).from(schema.contentIdeas);
const known = new Set(have.map((r) => r.t));
for (const [title, business, format, pillar, off, time] of IDEAS) {
  if (known.has(title)) continue;
  const plannedAt = off >= 0 && time ? parseRigaLocal(`${addDaysYmd(monday, off)}T${time}`) : null;
  await db().insert(schema.contentIdeas).values({ title, business, format, pillar: pillar as never, hook: "", cta: "", plannedAt, status: plannedAt ? "planned" : "new", source: "manual", details: { demo: true }, updatedAt: new Date() });
}

for (const [business, name] of [["polar", "отзыв"], ["polar", "акция"], ["homestory", "проект"]] as const) {
  await db().insert(schema.libraryTags).values({ business, name }).onConflictDoNothing();
}

const KN: [("polar" | "homestory"), "document" | "rule", string, string][] = [
  ["polar", "rule", "Без лечебных обещаний", "Не обещаем лечебный эффект и не называем холод лекарством. Говорим о ритуале, самочувствии и опыте гостя."],
  ["polar", "document", "О клубе", "Polar Recovery Club: ледяные купели и сауна, Piņķi. Запись по расписанию, новичкам помогаем на первом сеансе."],
  ["homestory", "document", "О HomeStory", "HomeStory Riga: пошив штор и химчистка. Замер, подбор ткани, пошив и монтаж."],
];
for (const [business, kind, title, content] of KN) {
  const [x] = await db().select({ id: schema.knowledgeEntries.id }).from(schema.knowledgeEntries).where(and(eq(schema.knowledgeEntries.business, business), eq(schema.knowledgeEntries.title, title)));
  if (!x) await db().insert(schema.knowledgeEntries).values({ business, kind, title, content, status: "active", source: "demo" });
}

const [mt] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.manualTrends);
if (!mt.n) await db().insert(schema.manualTrends).values({ business: "polar", week: monday, network: "tiktok", title: "Холодная вода после сауны: «30 секунд»", note: "Повторить в формате «первые 30 секунд в купели», без обещаний пользы." });

console.log("demo content seeded");
await closeDb();
