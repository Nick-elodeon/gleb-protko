import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { kindNeeds2fa, requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { userActor, withTx } from "@/lib/mutate";
import { deliverMany } from "@/lib/notify";
import {
  approvalViews, assertMayHandle, cancelApproval, decide, handOverApproval, handoverCandidates, redoApproval, retryApproval, snoozeApproval,
} from "@/lib/approvals";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { isAdsActionKind } from "@/lib/ads/actions/model";
import { prepareAgain } from "@/lib/ads/actions/service";
import { assertApprovalId } from "@/lib/auth/biz-guard";

type Ctx = { params: Promise<{ id: string; action: string }> };

const Decide = z.object({
  decision: z.enum(["approve", "reject"]), editedPayload: z.record(z.string(), z.unknown()).optional(),
  comment: z.string().max(2000).optional(), reason: z.string().max(500).optional(), via: z.enum(["web", "telegram"]).optional(),
  /** Step-up code for the owner-only kinds of 5E (also accepted through the fresh step-up window). */
  code: z.string().max(32).optional(),
});
/** Kinds that need the owner, the web and a fresh step-up to be APPROVED (a rejection needs nothing). */
const STEP_UP_KINDS = new Set(["data.delete", "data.retention"]);
const Snooze = z.object({ preset: z.enum(["tomorrow", "monday"]).optional(), until: z.string().datetime({ offset: true }).optional() }).refine((v) => v.preset || v.until, "Выберите, до когда отложить");
const Revise = z.object({ comment: z.string().trim().min(2, "Напишите, что поменять").max(2000) });
const Handover = z.object({ userId: z.string().uuid() });

async function viewOf(s: Awaited<ReturnType<typeof requireSession>>, id: string) {
  const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, id));
  return a ? (await approvalViews(s, [a]))[0] : null;
}

/** POST /api/approvals/:id/(decide|snooze|handover|redo|retry|cancel|revise) */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const p = await params;
  const id = uuidParam(p.id, "Решение");
  await assertApprovalId(s, id);
  const actor = userActor(s.userId);
  switch (p.action) {
    case "decide": {
      const b = await parseBody(req, Decide);
      if (b.decision === "approve") {
        const [ap] = await db().select({ kind: schema.approvals.kind }).from(schema.approvals).where(eq(schema.approvals.id, id));
        if (ap && STEP_UP_KINDS.has(ap.kind)) {
          if (s.role !== "owner") throw new HttpError(403, "Это решение принимает только владелец.");
          if (b.via === "telegram") throw new HttpError(403, "Это решение принимается только на сайте.");
          await requireStepUp(s, { code: b.code });
        }
        // Critic P0-5: approving a marketing money action (ads.* / mkt.*) needs 2FA turned on and a fresh step-up, web only.
        if (ap && kindNeeds2fa(ap.kind)) {
          if (b.via === "telegram") throw new HttpError(403, "Это решение принимается только на сайте.");
          await requireStepUp(s, { code: b.code, require2fa: true });
        }
      }
      const r = await decide(s, id, b.decision, { comment: b.comment, reason: b.reason, editedPayload: b.editedPayload, via: b.via });
      if (r.outcome === "expired") throw new HttpError(409, "Срок вышел: решение перенесено в «Истекло», ничего не выполнено.");
      if (r.outcome === "stale") throw new HttpError(409, "Объект изменился после запроса. Нажмите «Переделать»: карточка обновится по свежим данным.");
      const failed = r.settled === "failed";
      const message = b.decision === "reject" ? "Отклонено" : failed ? "Утверждено, но выполнить не удалось: см. «Сбои автоматики»" : "Утверждено";
      return json({ ok: !failed, outcome: r.outcome, settled: r.settled, message, approval: await viewOf(s, id) });
    }
    case "snooze": {
      const b = await parseBody(req, Snooze);
      await withTx((tx) => snoozeApproval(tx, id, b.preset ?? { until: new Date(b.until!) }, actor));
      return json({ ok: true, message: "Отложено" });
    }
    case "handover": {
      const b = await parseBody(req, Handover);
      const r = await withTx((tx) => handOverApproval(tx, id, b.userId, actor));
      await deliverMany(r.notificationIds);
      return json({ ok: true, message: "Передано" });
    }
    case "redo": {
      // M3-1: a cabinet action is «Перечитать и подготовить заново»: supersede, then prepare from a fresh object (limits again)
      const [old] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, id));
      if (old && isAdsActionKind(old.kind)) {
        await withTx((tx) => redoApproval(tx, id, actor));
        const p = await prepareAgain(s, old);
        return json({ ok: true, id: p.approvalId, message: "Перечитали и подготовили заново" });
      }
      const r = await withTx((tx) => redoApproval(tx, id, actor));
      await deliverMany(r.notificationIds);
      return json({ ok: true, id: r.id, message: "Карточка обновлена по свежим данным" });
    }
    case "retry": {
      if (s.role !== "owner") throw new HttpError(403, "Повторить может владелец.");
      const r = await retryApproval(id);
      return json({ ok: r === "done", settled: r, message: r === "done" ? "Выполнено" : "Снова не получилось: смотрите причину в карточке" });
    }
    case "cancel": {
      await withTx((tx) => cancelApproval(tx, id, actor));
      return json({ ok: true, message: "Запрос отозван" });
    }
    case "revise": {
      // «Комментарий» → версия 2 карточки (ИИ переделывает текст). Виды без правки текста: ok=false, code not_supported (кнопка закрывает как «Нет · нужна правка»).
      const b = await parseBody(req, Revise);
      const { reviseApproval } = await import("@/lib/approvals/revise");
      const r = await reviseApproval(s, id, b.comment);
      return json(r);
    }
    case "level": {
      // ⋯ «Решать такое без меня»: карточка `rule.level_change` для функции этого предложения (решает только тот, кто вправе менять уровни)
      if (s.role !== "owner") throw new HttpError(403, "Это решает владелец.");
      const { requestLevelChangeNow } = await import("@/lib/decisions/level-change");
      return json(await requestLevelChangeNow(id));
    }
    case "candidates": {
      const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, id));
      if (!a) return json({ items: [] });
      await assertMayHandle(a, s.userId);
      return json({ items: await handoverCandidates(a, s.userId) });
    }
    default:
      throw new HttpError(404, "Неизвестное действие");
  }
});
