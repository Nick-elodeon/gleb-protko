/**
 * Записи в Meta для запуска рекламы. Только здесь создаются объекты кабинета; вызывает их только `service.ts` (после «Да» в «Решениях»).
 * Каждый вызов — один POST через `metaCallFull` (ключ доступа уходит только в запросе, ошибки чистятся), без повторов:
 * ответ Meta с ошибкой = «не сделано», нет ответа / 5xx = «неизвестно» (человек проверяет кабинет, панель сама не повторяет).
 * В тестах сеть подменяется `setMetaFetch` (настоящих вызовов нет).
 */
import { graphBase, metaCallFull } from "@/lib/integrations/http";
import type { ProviderCtx } from "../providers/types";
import { classifyWriteError } from "../providers/meta";
import { MutationRejected } from "../providers/types";
import { ThrottleStop, type BucThrottle } from "../buc";

export type WriteResult = { id: string | null; requestId: string | null; raw: Record<string, unknown> };

async function post(ctx: ProviderCtx, path: string, params: Record<string, string>): Promise<WriteResult> {
  let res: { data: Record<string, unknown>; headers: Headers };
  try {
    res = await metaCallFull<Record<string, unknown>>(graphBase("facebook"), "POST", path, params, ctx.token);
  } catch (e) {
    throw classifyWriteError(e);
  }
  try { await (ctx.throttle as Partial<Pick<BucThrottle, "afterCall">>).afterCall?.(res.headers); } catch (e) { if (!(e instanceof ThrottleStop)) throw e; }
  const id = typeof res.data?.id === "string" ? res.data.id : null;
  return { id, requestId: res.headers.get("x-fb-trace-id") ?? res.headers.get("x-fb-request-id") ?? null, raw: res.data ?? {} };
}

/** `act_…/adimages` with the bytes of the picture → its hash (Meta keeps the picture in the cabinet's library). */
export async function uploadImage(ctx: ProviderCtx, bytesBase64: string, name: string): Promise<{ hash: string; requestId: string | null }> {
  const r = await post(ctx, `${ctx.account.externalId}/adimages`, { bytes: bytesBase64, name: name.slice(0, 80) });
  const images = (r.raw.images ?? {}) as Record<string, { hash?: string }>;
  const hash = Object.values(images).find((x) => typeof x?.hash === "string")?.hash ?? null;
  if (!hash) throw new MutationRejected("Meta не вернула загруженную картинку.");
  return { hash, requestId: r.requestId };
}

export const createObject = (ctx: ProviderCtx, edge: "campaigns" | "adsets" | "adcreatives" | "ads", params: Record<string, string>) =>
  post(ctx, `${ctx.account.externalId}/${edge}`, params);

export async function setStatus(ctx: ProviderCtx, objectId: string, status: "ACTIVE" | "PAUSED"): Promise<{ requestId: string | null }> {
  const r = await post(ctx, objectId, { status });
  if (r.raw.success === false) throw new MutationRejected("Meta не подтвердила изменение (success=false).");
  return { requestId: r.requestId };
}
