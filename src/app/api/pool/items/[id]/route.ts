import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json } from "@/lib/http";
import { patchMaterial, PoolActionError } from "@/lib/pool/actions";

const Body = z.object({
  peopleState: z.enum(["none", "present"]).optional(), business: z.enum(["polar", "homestory"]).nullable().optional(),
  state: z.enum(["inbox", "ready", "archived", "trashed", "hold"]).optional(), holdReason: z.string().max(200).nullable().optional(),
  title: z.string().max(120).nullable().optional(), note: z.string().max(2000).nullable().optional(), tagsManual: z.array(z.string().max(40)).max(30).optional(),
  season: z.string().max(20).nullable().optional(), confirmRights: z.boolean().optional(),
  rights: z.enum(["own", "client_ugc_permission", "stock_licensed", "third_party", "unknown"]).optional(),
  minorsPossible: z.boolean().optional(), aiAllowed: z.boolean().optional(),
  /** Код 2FA для «Можно показывать ИИ» (S1: без кода и без 2FA — 403). */
  code: z.string().max(20).optional(),
}).strict();

export const PATCH = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  const { id } = await ctx.params;
  try {
    const { code, ...patch } = Body.parse(await req.json());
    // Показать материал ИИ (с людьми или без) — решение владельца с кодом: S1, `ai_allow` пула.
    if (patch.aiAllowed === true) await requireStepUp(s, { code, require2fa: true });
    { const { transcriptionQueued, ...material } = await patchMaterial(s, id, patch); return json({ material, transcriptionQueued }); }
  }
  catch (e) { if (e instanceof PoolActionError) return json({ error: e.message }, e.status); throw e; }
});
