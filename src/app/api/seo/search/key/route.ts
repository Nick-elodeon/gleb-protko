import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { userActor } from "@/lib/mutate";
import { db, schema } from "@/lib/db";
import { revokeCredential, saveCredential } from "@/lib/integrations/credentials";
import { GoogleSaError, SA_ERROR_TEXT, inspectSaKey, resetSaCache } from "@/lib/search/google-sa";
import { needOwner, searchSession } from "../_lib";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("upload"), key: z.string().min(20).max(20_000), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("remove"), stepUpCode: z.string().max(20).optional() }),
]);

const active = () => {
  const t = schema.integrationCredentials;
  return db().select({ id: t.id }).from(t).where(and(eq(t.provider, "google_sa"), eq(t.status, "active")));
};

/**
 * POST /api/seo/search/key — the owner uploads the JSON key of the panel's Google service account (the file picked on his computer; step-up
 * first). It is checked, stored encrypted like every integration secret and never returned: the answer carries the public e-mail only.
 * `remove` deletes the ciphertext.
 */
export const POST = route(async (req: Request) => {
  const s = await searchSession();
  needOwner(s);
  const b = await parseBody(req, Body);
  await requireStepUp(s, { code: b.stepUpCode });
  const actor = userActor(s.userId);
  const old = await active();
  if (b.action === "remove") {
    for (const o of old) await revokeCredential(o.id, actor);
    resetSaCache();
    return json({ ok: true, removed: old.length });
  }
  let pub: { email: string; projectId: string | null };
  try { pub = inspectSaKey(b.key); } catch (e) {
    throw new HttpError(400, e instanceof GoogleSaError ? SA_ERROR_TEXT[e.code] : SA_ERROR_TEXT.KEY_INVALID);
  }
  const c = await saveCredential({
    provider: "google_sa", authMode: "service_account", label: "Google: сервисный аккаунт", secret: b.key, status: "active",
    meta: { email: pub.email, projectId: pub.projectId }, actor,
  });
  for (const o of old) if (o.id !== c.id) await revokeCredential(o.id, actor);
  resetSaCache();
  return json({ ok: true, email: pub.email, projectId: pub.projectId }, 201);
});
