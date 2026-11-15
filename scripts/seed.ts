/**
 * Seed: owner account, brand kit, content-idea backlog and starter hypotheses
 * (from the Polar marketing playbook). Safe to re-run.
 *   OWNER_EMAIL=... OWNER_PASSWORD=... npm run seed
 */
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { db, schema, closeDb } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth";
import { DEFAULT_BRAND } from "../src/lib/brand-defaults";
import { seedTaskTemplates } from "../src/lib/db/seeds";

type Idea = [title: string, format: "story" | "post" | "carousel" | "reel", pillar: typeof schema.contentIdeas.$inferInsert["pillar"], hook: string, cta: string];

const IDEAS: Idea[] = [
  ["Первые 30 секунд", "reel", "experience", "Он сказал, что не сможет. Смотрим 30 секунд", "Первая сессия — запись в профиле"],
  ["Что взять с собой", "carousel", "education", "Не покупай ничего лишнего: 5 вещей", "Сохрани и возьми с собой"],
  ["Дыхание перед погружением", "reel", "education", "Сделай это за 20 секунд до холода", "Спроси тренера в директ"],
  ["+4 °C или +7 °C?", "story", "education", "Какую купель выбрать новичку?", "Опрос → запись"],
  ["Рутина бойца", "reel", "community", "Как восстанавливается атлет после спарринга", "Приходите командой"],
  ["Миф или правда", "story", "education", "Нужно ли держаться 10 минут?", "Ответ в следующей сторис"],
  ["Чайный ритуал после", "reel", "experience", "Самая приятная часть", "Приходи за теплом тоже"],
  ["Корпоратив: 60 минут вместо митинга", "carousel", "offer", "Команда 8 человек, 1 час, 0 слайдов", "Запросить предложение"],
  ["Челлендж 30 дней", "reel", "community", "День 1: 30 секунд", "Присоединяйся"],
  ["Безопасность прежде всего", "carousel", "education", "Кому лучше пропустить или спросить врача", "Читай FAQ"],
  ["Контраст: сауна → холод", "reel", "experience", "Как это ощущается", "Забронируй сессию"],
  ["Подруги в холоде", "story", "community", "Тащим подругу на первую сессию", "Отметь подругу"],
  ["Отзыв дня", "post", "results", "Цитата гостя (с согласия)", "Оставь свой отзыв"],
  ["Домашняя купель: сколько места нужно", "carousel", "home_tubs", "Измерь балкон или двор", "Заявка на консультацию"],
  ["Установка купели — таймлапс", "reel", "home_tubs", "От доставки до первого погружения", "Запросить консультацию"],
  ["Студия vs домашняя купель", "carousel", "home_tubs", "Честное сравнение", "Сначала попробуй в студии"],
  ["Слоты недели", "story", "offer", "Слоты на этой неделе", "Запись по ссылке в профиле"],
  ["Ошибки новичков", "reel", "education", "Не делай так в первый раз", "Запись на сессию с гидом"],
  ["Один день клуба", "reel", "experience", "От двери до чая", "Первая сессия"],
  ["Pirts + aukstums", "carousel", "experience", "Mūsu tradīcija jaunā formātā", "Pieraksties"],
  ["Топ-5 вопросов", "carousel", "education", "Это больно? Сколько минут? Нужен купальник?", "Остались вопросы — директ"],
  ["Знакомство с гидом", "reel", "community", "Кто встречает тебя у двери", "Приходи познакомиться"],
  ["Итоги месяца", "carousel", "community", "Клуб в цифрах", "Следи за новостями"],
  ["Зимний вызов", "reel", "offer", "Минус на улице — +4 внутри", "Слоты на выходные"],
];

const HYPOTHESES = [
  { title: "Цены в Highlights поднимут запись", ifThen: "Если опубликовать цены и пакеты в Highlights, то конверсия профиль → запись вырастет", metric: "Записи из Instagram/неделя", target: "+20% за 4 недели", status: "hypothesis" as const },
  { title: "Видео реакций новичков", ifThen: "Если публиковать 2 Reels «первый раз» в неделю, то первых визитов станет больше", metric: "Первые визиты/неделя", target: "+5 первых визитов/мес", status: "hypothesis" as const },
  { title: "Корпоративные recovery-дни", ifThen: "Если предложить HR-оффер для команд 6–12 человек, то получим 2 корпоратива в месяц", metric: "Корпоративные брони", target: "2/мес", status: "idea" as const },
  { title: "Партнёрство с бойцовскими клубами", ifThen: "Если дать промокод 3 залам, то 10% новых клиентов придут по нему", metric: "Использования промокода", target: "10 за месяц", status: "idea" as const },
  { title: "RU-контент в ленте", ifThen: "Если 40% постов делать на русском, то вовлечённость русскоязычной аудитории вырастет", metric: "Сохранения + ответы на RU-постах", target: "×1.5", status: "idea" as const },
];

async function main() {
  const email = (process.env.OWNER_EMAIL ?? "owner@polar.local").toLowerCase();
  const generated = !process.env.OWNER_PASSWORD && process.env.NODE_ENV === "production";
  const password = process.env.OWNER_PASSWORD ?? (generated ? randomBytes(9).toString("base64url") : "change-me-now");
  const [existing] = await db().select().from(schema.users).where(eq(schema.users.email, email));
  if (!existing) {
    await db().insert(schema.users).values({
      email, name: process.env.OWNER_NAME ?? "Владелец", role: "owner", job: "owner",
      canFinance: true, canHealth: true, canExport: true, canApprove: true, passwordHash: await hashPassword(password),
      telegramChatId: process.env.OWNER_TELEGRAM_CHAT_ID ?? null,
    });
    console.log(`✓ owner ${email}${process.env.OWNER_PASSWORD ? "" : generated ? ` / пароль: ${password} (сохраните, показывается один раз)` : " / change-me-now (смени пароль!)"}`);
  }
  await db().insert(schema.brand).values(DEFAULT_BRAND).onConflictDoNothing();
  const ideas = await db().select({ id: schema.contentIdeas.id }).from(schema.contentIdeas).limit(1);
  if (!ideas.length) {
    await db().insert(schema.contentIdeas).values(IDEAS.map(([title, format, pillar, hook, cta]) => ({ title, format, pillar, hook, cta })));
    console.log(`✓ ${IDEAS.length} content ideas`);
  }
  const hyp = await db().select({ id: schema.hypotheses.id }).from(schema.hypotheses).limit(1);
  if (!hyp.length) {
    await db().insert(schema.hypotheses).values(HYPOTHESES);
    console.log(`✓ ${HYPOTHESES.length} hypotheses`);
  }
  const tpl = await seedTaskTemplates();
  if (tpl) console.log(`✓ ${tpl} task templates`);
  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
