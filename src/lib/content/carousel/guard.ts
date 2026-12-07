import { z } from "zod";
import { requireSession, HttpError, type Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Business } from "@/lib/db/schema";
import type { Actor } from "@/lib/mutate";

export const BusinessId = z.enum(["polar", "homestory"]);

/** Signed in, feature flag on, `content.write` in this business (rights and scope: SMM / manager / owner of that business only). */
export async function guard(business: Business, flag: "content.carousel" | "content.knowledge" = "content.carousel"): Promise<{ s: Session; actor: Actor }> {
  const s = await requireSession("staff");
  if (!(await loadFeatureFlags())[flag]) throw new HttpError(404, "Этот раздел выключен");
  if (!can(s, "content.write", { business })) throw new HttpError(403, "Недостаточно прав для этого бизнеса");
  return { s, actor: { kind: "user", id: s.userId } };
}

export async function postBusiness(postId: string): Promise<Business> {
  const { db, schema } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");
  const [p] = await db().select({ b: schema.posts.business, f: schema.posts.format }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) throw new HttpError(404, "Пост не найден");
  return p.b;
}

/** SA `canSet` (OWNER/ADMIN): the brand's look for every next carousel («Сделать дизайном бренда», «Для всех следующих»). */
export const canSetBrandDesign = (s: Pick<Session, "role">) => s.role === "owner" || s.role === "manager";
