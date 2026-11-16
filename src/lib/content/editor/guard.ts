import { z } from "zod";
import { requireSession, HttpError, type Session } from "@/lib/auth";
import { can, type Action } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Business } from "@/lib/db/schema";
import type { Actor } from "@/lib/mutate";

export const Biz = z.enum(["polar", "homestory"]);

/** Signed in, `content.editor` on, and `action` allowed in THIS business (rights and scope of the carousel studio). */
export async function editorGuard(business: Business, action: Action = "content.write"): Promise<{ s: Session; actor: Actor }> {
  const s = await requireSession("staff");
  if (!(await loadFeatureFlags())["content.editor"]) throw new HttpError(404, "Редактор слайдов выключен");
  if (!can(s, action, { business })) throw new HttpError(403, action === "content.write" ? "Недостаточно прав для этого бизнеса" : "Это действие доступно только владельцу");
  return { s, actor: { kind: "user", id: s.userId } };
}

const hits = new Map<string, number[]>();
/** Small in-process limiter for the CPU-heavy preview render (per user). */
export function rateLimit(key: string, max: number, windowMs: number): void {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) throw new HttpError(429, "Слишком часто: подождите несколько секунд.");
  list.push(now); hits.set(key, list);
}
