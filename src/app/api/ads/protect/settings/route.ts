import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, uuidParam } from "@/lib/http";
import { addWhitelist, removeWhitelist, setBusinessSettings, setBypass, setCampaignMode } from "@/lib/ads/protect/settings";
import { setLia } from "@/lib/ads/protect/hits";

const biz = z.enum(["polar", "homestory"]);
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("business"), business: biz, mode: z.enum(["off", "alert", "propose"]).optional(), thresholds: z.record(z.string(), z.number()).optional(), autopauseHours: z.number().int().optional(), maxPerDay: z.number().int().optional(), maxPerWeek: z.number().int().optional(), maxPerBusinessDay: z.number().int().optional(), endCalibration: z.boolean().optional(), code: z.string().max(32).optional() }),
  z.object({ op: z.literal("campaign"), business: biz, platform: z.enum(["meta", "google"]), campaignId: z.string().min(1).max(64), mode: z.enum(["off", "alert", "propose", "auto"]), hours: z.number().int().optional(), code: z.string().max(32).optional() }),
  z.object({ op: z.literal("whitelist_add"), business: biz, kind: z.enum(["ip", "cidr", "campaign", "period", "referrer"]), value: z.string().max(200), from: z.string().datetime().optional(), to: z.string().datetime().optional(), note: z.string().max(200).optional(), code: z.string().max(32).optional() }),
  z.object({ op: z.literal("whitelist_remove"), id: z.string(), code: z.string().max(32).optional() }),
  z.object({ op: z.literal("bypass"), mkt_alarm: z.boolean(), mkt_autopause: z.boolean(), code: z.string().max(32).optional() }),
  z.object({ op: z.literal("lia"), signed: z.boolean(), version: z.string().max(40), code: z.string().max(32).optional() }),
]);

/** Thresholds, modes, whitelists, the quiet-hours bypass and the LIA flag: owner only, with a fresh step-up (F.10). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (s.role !== "owner") throw new HttpError(403, "Пороги, режимы и белые списки меняет только владелец.");
  const b = Body.parse(await req.json());
  await requireStepUp(s, { code: b.code, require2fa: true });
  const ss = { ...s, stepUpUntil: Date.now() + 60_000 };
  switch (b.op) {
    case "business": { const { op: _o, business, code: _c, ...patch } = b; return json({ ok: true, settings: await setBusinessSettings(ss, business, patch) }); }
    case "campaign": return json({ ok: true, settings: await setCampaignMode(ss, b.business, b.platform, b.campaignId, b.mode, { hours: b.hours }) });
    case "whitelist_add": return json({ ok: true, item: await addWhitelist(ss, b.business, { kind: b.kind, value: b.value, validFrom: b.from ? new Date(b.from) : null, validTo: b.to ? new Date(b.to) : null, note: b.note }) });
    case "whitelist_remove": await removeWhitelist(ss, uuidParam(b.id, "Запись")); return json({ ok: true });
    case "bypass": await setBypass(ss, { mkt_alarm: b.mkt_alarm, mkt_autopause: b.mkt_autopause }); return json({ ok: true });
    case "lia": return json({ ok: true, lia: await setLia(s.userId, b.signed, b.version) });
  }
});
