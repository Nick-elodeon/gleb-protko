import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { accountViews, checkLogin, clearAccount, resetClients, saveAccount } from "@/lib/suppliers/accounts";
import { ownerSession, ownerStepUp } from "../../integrations/meta-ads/_lib";
import { t } from "@/i18n";
import { enqueue, Q } from "@/lib/queue";

export const dynamic = "force-dynamic";

const S = z.enum(["zaluzi", "dextera"]);
const Body = z.discriminatedUnion("action", [
  // the password is write-only: stored encrypted, never returned; empty = keep the stored one
  z.object({ action: z.literal("save"), supplier: S, company: z.string().max(200).optional(), login: z.string().min(1).max(200), password: z.string().max(300).optional(), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("check"), supplier: S }),
  z.object({ action: z.literal("clear"), supplier: S, stepUpCode: z.string().max(20).optional() }),
  // owner 15.12: «Обновить каталог сейчас» — the nightly catalog sync + price watch, started now (one at a time)
  z.object({ action: z.literal("syncNow") }),
]);

/** «Настройки → Поставщики»: status of each supplier login (never a password). Owner only. */
export const GET = route(async () => {
  await ownerSession();
  return json({ accounts: await accountViews() });
});

export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  if (b.action === "save") {
    const s = await ownerStepUp(b.stepUpCode);
    const view = await saveAccount(b.supplier, { company: b.company, login: b.login, password: b.password }, s.userId);
    if (!view.hasPassword) throw new HttpError(422, t("suppliers.err.password"));
    resetClients();
    // check right away: the owner sees «подключён» / «ошибка входа» after one click
    return json({ ok: true, account: await checkLogin(b.supplier) });
  }
  if (b.action === "syncNow") { await ownerSession(); await enqueue(Q.suppliersNightly, {}, { singletonKey: "suppliers-now", singletonSeconds: 15 * 60 }); return json({ ok: true }); }
  if (b.action === "clear") { await ownerStepUp(b.stepUpCode); await clearAccount(b.supplier); resetClients(); return json({ ok: true }); }
  await ownerSession();
  return json({ ok: true, account: await checkLogin(b.supplier) });
});
