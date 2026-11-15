/**
 * Reference data written by the seed scripts (idempotent: existing rows are never overwritten).
 * - TASK_TEMPLATES: the 6 starter templates of SPEC §3.6 (scripts/seed.ts — every environment).
 * - DEMO_USERS: one person per job for the demo (scripts/seed-demo.ts only).
 */
import { db, schema } from "./index";
import type { Business, Job, TemplateItem, TemplateSubtask } from "./schema";
import { hashPassword } from "../auth";

type Tpl = {
  key: string; business: Business; title: string; defaultAssigneeJob: Job; dueOffsetMin?: number; needsReview?: boolean;
  items: TemplateItem[]; subtasks?: TemplateSubtask[];
};

export const TASK_TEMPLATES: Tpl[] = [
  {
    key: "hs.measure", business: "homestory", title: "Замер", defaultAssigneeJob: "manager",
    items: [
      { text: "Подтвердить время клиенту", valueType: "check" },
      { text: "Фото каждого окна", valueType: "photo", required: true },
      { text: "Количество окон", valueType: "number", min: 1, max: 50 },
      { text: "Размеры внесены в заказ", valueType: "check" },
      { text: "Ткани показаны", valueType: "check" },
    ],
  },
  {
    key: "hs.install", business: "homestory", title: "Монтаж", defaultAssigneeJob: "master",
    items: [
      { text: "Позвонить клиенту за 1 час", valueType: "check" },
      { text: "Фото «до»", valueType: "photo" },
      { text: "Фото «после»", valueType: "photo", required: true },
      { text: "Доплата получена", valueType: "check" },
      { text: "Акт выполненных работ", valueType: "text" },
    ],
  },
  {
    key: "hs.sewing", business: "homestory", title: "Пошив: полный цикл", defaultAssigneeJob: "manager",
    items: [],
    subtasks: [
      { title: "Раскрой", assigneeJob: "master", dueOffsetDays: 2 },
      { title: "Пошив", assigneeJob: "master", dueOffsetDays: 7 },
      { title: "ОТК", assigneeJob: "manager", dueOffsetDays: 8 },
      { title: "Упаковка", assigneeJob: "master", dueOffsetDays: 9 },
    ],
  },
  {
    key: "polar.shift_open", business: "polar", title: "Открытие смены", defaultAssigneeJob: "admin",
    items: [
      { text: "Температура воды, купель 1 (°C)", valueType: "number", required: true, metricKey: "water.temp.tub1", min: 4, max: 7 },
      { text: "Температура сауны (°C)", valueType: "number", metricKey: "sauna.temp", min: 70, max: 100 },
      { text: "Полотенца разложены", valueType: "check" },
      { text: "Касса открыта, сумма (€)", valueType: "number", metricKey: "cash.open" },
      { text: "Фото зоны", valueType: "photo" },
    ],
  },
  {
    key: "polar.shift_close", business: "polar", title: "Закрытие смены", defaultAssigneeJob: "admin",
    items: [
      { text: "Наличные в кассе (€)", valueType: "number", required: true, metricKey: "cash.close" },
      { text: "Уборка сделана", valueType: "check" },
      { text: "Температура воды (°C)", valueType: "number", metricKey: "water.temp.tub1", min: 4, max: 7 },
      { text: "Все визиты отмечены", valueType: "check", required: true },
    ],
  },
  {
    key: "hs.cleaning_intake", business: "homestory", title: "Приёмка в химчистку", defaultAssigneeJob: "manager",
    items: [
      { text: "Количество полотен", valueType: "number", required: true, min: 1, max: 200 },
      { text: "Фото каждого полотна", valueType: "photo", required: true },
      { text: "Дефекты описаны", valueType: "text" },
    ],
  },
];

/** Insert missing templates; edited ones stay as the owner changed them. Returns the number added. */
export async function seedTaskTemplates(): Promise<number> {
  const rows = await db().insert(schema.taskTemplates).values(TASK_TEMPLATES.map((t) => ({
    key: t.key, business: t.business, title: t.title, defaultAssigneeJob: t.defaultAssigneeJob, dueOffsetMin: t.dueOffsetMin ?? null,
    needsReview: t.needsReview ?? false, items: t.items, subtasks: t.subtasks ?? [],
  }))).onConflictDoNothing().returning({ key: schema.taskTemplates.key });
  return rows.length;
}

type DemoUser = {
  email: string; name: string; password: string; role: "manager" | "staff"; job: Job; businesses: Business[];
  canHealth?: boolean; canApprove?: boolean; approveLimitCents?: number;
};

/** One person per job (SPEC §1.1). Demo only: passwords are public. */
export const DEMO_USERS: DemoUser[] = [
  { email: "admin@demo.local", name: "Анна (админ Polar)", password: "demo-admin", role: "manager", job: "admin", businesses: ["polar"], canHealth: true },
  { email: "manager@demo.local", name: "Илзе (менеджер HomeStory)", password: "demo-manager", role: "manager", job: "manager", businesses: ["homestory"], canApprove: true, approveLimitCents: 150000 },
  { email: "master@demo.local", name: "Ольга (швея)", password: "demo-master", role: "staff", job: "master", businesses: ["homestory"] },
  { email: "smm@demo.local", name: "Лиена (SMM)", password: "demo-smm", role: "staff", job: "smm", businesses: ["polar", "homestory"] },
];

/** Insert missing demo users (matched by e-mail). Returns the e-mails added. */
export async function seedDemoUsers(): Promise<string[]> {
  const added: string[] = [];
  for (const u of DEMO_USERS) {
    const rows = await db().insert(schema.users).values({
      email: u.email, name: u.name, passwordHash: await hashPassword(u.password), role: u.role, job: u.job, businesses: u.businesses,
      canHealth: u.canHealth ?? false, canApprove: u.canApprove ?? false, approveLimitCents: u.approveLimitCents ?? null,
    }).onConflictDoNothing().returning({ email: schema.users.email });
    if (rows.length) added.push(u.email);
  }
  return added;
}
