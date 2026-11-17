import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { requireSession } from "@/lib/auth";
import { getSetting, setSetting } from "@/lib/settings";
import { mutate, userActor, withTx } from "@/lib/mutate";

const str = (n: number) => z.string().trim().max(n).default("");
const Body = z.object({
  seller: z.object({ name: str(160), regNo: str(40), vatNo: str(40), address: str(300), phone: str(40), email: str(120), iban: str(40), bank: str(120) }),
  vat: z.object({ mode: z.enum(["included", "excluded", "off"]), rate: z.number().min(0).max(100) }),
  invoice: z.object({ seriesPolar: z.string().trim().regex(/^[A-Za-z0-9]{1,6}$/, "Серия: 1–6 букв или цифр"), seriesHomestory: z.string().trim().regex(/^[A-Za-z0-9]{1,6}$/, "Серия: 1–6 букв или цифр"), dueDays: z.number().int().min(0).max(365), footer: str(500) }),
  categories: z.array(z.object({ key: z.string().trim().regex(/^[a-z0-9_]{1,30}$/, "Ключ категории: латиница, цифры, _"), label: z.string().trim().min(1).max(60) })).min(1).max(40),
});

export const GET = route(async () => {
  await requireSession("owner");
  return json({ seller: await getSetting("money.seller"), vat: await getSetting("money.vat"), invoice: await getSetting("money.invoice"), categories: await getSetting("money.expenseCategories") });
});

/** Seller details, VAT, number series and the expense dictionary: owner only. Changing a series affects NEW numbers only. */
export const PUT = route(async (req: Request) => {
  const s = await requireSession("owner");
  const b = await parseBody(req, Body);
  if (new Set(b.categories.map((c) => c.key)).size !== b.categories.length) return json({ error: "Ключи категорий повторяются." }, 422);
  await setSetting("money.seller", b.seller as never);
  await setSetting("money.vat", b.vat);
  await setSetting("money.invoice", b.invoice);
  await setSetting("money.expenseCategories", b.categories as never);
  await withTx((tx) => mutate(tx, { entityType: "setting", entityId: "money", action: "update", actor: userActor(s.userId), changes: { money: [null, "реквизиты, PVN, серии или категории изменены"] } }));
  return json({ ok: true });
});
