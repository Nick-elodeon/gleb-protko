import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { setSetting, getSetting } from "@/lib/settings";
import { setConfirmText } from "@/lib/crm/bookings";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Время в формате ЧЧ:ММ");
const key = z.string().regex(/^[a-z0-9_-]{1,40}$/, "Ключ: латиница, цифры, «-» и «_»");
const day = z.tuple([hhmm, hhmm]).nullable();
const price = z.number().min(0).max(100_000).nullable();

const Body = z.object({
  resources: z.array(z.object({ key, name: z.string().trim().min(1, "Укажите название ресурса").max(60), capacity: z.number().int().min(1).max(50) })).min(1, "Нужен хотя бы один ресурс").max(12),
  hours: z.object({ mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day }),
  services: z.array(z.object({ key, name: z.string().trim().min(1, "Укажите название услуги").max(80), resourceKey: key, durationMin: z.number().int().min(10).max(480), price })).min(1, "Нужна хотя бы одна услуга").max(40),
  passTypes: z.array(z.object({ key, title: z.string().trim().min(1, "Укажите название пакета").max(80), sessions: z.number().int().min(1).max(500), validDays: z.number().int().min(1).max(1500), price })).max(20),
  noShowPolicy: z.object({ createTask: z.boolean(), prepayRequired: z.boolean() }),
  confirmText: z.string().trim().min(10, "Текст подтверждения слишком короткий").max(1500),
  hoursConfirmed: z.boolean(),
});

const uniq = (list: { key: string }[], what: string) => {
  if (new Set(list.map((x) => x.key)).size !== list.length) throw new HttpError(400, `Ключи в разделе «${what}» должны быть разными`);
};

export const POST = route(async (req: Request) => {
  await requireSession("owner");
  let raw: unknown;
  try { raw = await req.json(); } catch { throw new HttpError(400, "Пустой или повреждённый запрос"); }
  const b = Body.parse(raw);
  uniq(b.resources, "Ресурсы"); uniq(b.services, "Услуги"); uniq(b.passTypes, "Пакеты");
  const keys = new Set(b.resources.map((r) => r.key));
  const bad = b.services.find((s) => !keys.has(s.resourceKey));
  if (bad) throw new HttpError(400, `Услуга «${bad.name}» привязана к ресурсу, которого нет в списке. Выберите ресурс из списка.`);
  for (const [d, h] of Object.entries(b.hours)) if (h && h[0] >= h[1]) throw new HttpError(400, `Часы работы (${d}): начало должно быть раньше конца`);
  await Promise.all([
    setSetting("polar.resources", b.resources), setSetting("polar.hours", b.hours), setSetting("polar.services", b.services), setSetting("polar.passTypes", b.passTypes),
    setSetting("polar.noShowPolicy", b.noShowPolicy), setSetting("polar.hoursConfirmed", b.hoursConfirmed), setConfirmText(b.confirmText),
  ]);
  return json({ ok: true });
});

export const GET = route(async () => {
  await requireSession("viewer");
  return json({ hoursConfirmed: await getSetting("polar.hoursConfirmed") });
});
