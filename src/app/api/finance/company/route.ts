import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { getSetting, setSetting } from "@/lib/settings";
import { assertBiz } from "@/lib/auth/biz-guard";

const txt = (n: number) => z.string().trim().max(n);
const Texts = z.object({ greeting: txt(500), terms: txt(4000) });
const Body = z.object({
  company: z.object({ name: txt(120), regNo: txt(40), vatNo: txt(40), address: txt(200), phone: txt(40), email: txt(120).refine((v) => !v || /^\S+@\S+\.\S+$/.test(v), "Неверный адрес почты"),
    iban: txt(40).refine((v) => !v || /^[A-Za-z]{2}\d{2}[A-Za-z0-9 ]{10,30}$/.test(v), "IBAN введён неверно: пример LV80BANK0000435195001"), bank: txt(80), showBank: z.boolean() }).optional(),
  prepayPercent: z.number().min(0).max(100).optional(),
  quoteValidDays: z.number().int().min(1).max(365).optional(),
  quoteLinkGraceDays: z.number().int().min(0).max(365).optional(),
  vat: z.object({ mode: z.enum(["included", "excluded", "off"]), rate: z.number().min(0).max(100), showLine: z.boolean() }).optional(),
  reviewUrl: txt(300).refine((v) => !v || /^https?:\/\//i.test(v), "Ссылка должна начинаться с https://").optional(),
  quoteTexts: z.object({ ru: Texts, lv: Texts, en: Texts }).optional(),
  discountPresets: z.array(z.object({ label: txt(60).min(1), percent: z.number().min(0).max(100) })).max(12).optional(),
  calc: z.object({ foldFactor: z.number().min(1).max(5), reservePercent: z.number().min(0).max(50), roundStep: z.number().min(0.1).max(2) }).optional(),
});
const EDITOR_KEYS = new Set(["discountPresets", "calc"]);

/** Настройки HomeStory для КП. Реквизиты, НДС, условия — только владелец; пресеты скидок и калькулятор — редактор. */
export const GET = route(async () => {
  await requireSession("viewer");
  const [company, prepayPercent, quoteValidDays, quoteLinkGraceDays, vat, reviewUrl, quoteTexts, discountPresets, calc] = await Promise.all([
    getSetting("homestory.company"), getSetting("homestory.prepayPercent"), getSetting("homestory.quoteValidDays"), getSetting("homestory.quoteLinkGraceDays"),
    getSetting("homestory.vat"), getSetting("homestory.reviewUrl"), getSetting("homestory.quoteTexts"), getSetting("homestory.discountPresets"), getSetting("homestory.calc"),
  ]);
  return json({ company, prepayPercent, quoteValidDays, quoteLinkGraceDays, vat, reviewUrl, quoteTexts, discountPresets, calc });
});

export const PUT = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  assertBiz(s, "homestory");
  const keys = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (!keys.length) throw new HttpError(422, "Нечего сохранять");
  if (s.role !== "owner" && keys.some((k) => !EDITOR_KEYS.has(k))) throw new HttpError(403, "Реквизиты, налоги и условия КП может менять только владелец");
  if (b.company) await setSetting("homestory.company", b.company);
  if (b.prepayPercent !== undefined) await setSetting("homestory.prepayPercent", b.prepayPercent);
  if (b.quoteValidDays !== undefined) await setSetting("homestory.quoteValidDays", b.quoteValidDays);
  if (b.quoteLinkGraceDays !== undefined) await setSetting("homestory.quoteLinkGraceDays", b.quoteLinkGraceDays);
  if (b.vat) await setSetting("homestory.vat", b.vat);
  if (b.reviewUrl !== undefined) await setSetting("homestory.reviewUrl", b.reviewUrl);
  if (b.quoteTexts) await setSetting("homestory.quoteTexts", b.quoteTexts);
  if (b.discountPresets) await setSetting("homestory.discountPresets", b.discountPresets);
  if (b.calc) await setSetting("homestory.calc", b.calc);
  return json({ ok: true });
});
