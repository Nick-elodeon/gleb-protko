import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { once } from "@/lib/crm/claims";
import { withTx, userActor } from "@/lib/mutate";
import { TASK_STATUSES, TASK_PRIORITIES, type Business } from "@/lib/db/schema";
import { createTask, createFromTemplate, createTaskFromComment, createTaskForEntity, entityLink, listTasks, TASK_VIEWS, type TaskInput } from "@/lib/crm/tasks";
import { getScope, scopeBiz } from "@/lib/scope";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { loadTarget } from "@/lib/activity/comments";
import { resolveQuick } from "@/app/api/quickadd/parse/resolve";
import { taskScope } from "./_lib";
import { assertLinks } from "@/lib/auth/biz-guard";

const BIZ = z.enum(["polar", "homestory"]);
const When = z.string().datetime({ offset: true });

/** GET /api/tasks?view&assignee&status&due&business&label&q&sort — the list of a view (staff: only own). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const u = new URL(req.url).searchParams;
  const view = z.enum(TASK_VIEWS).catch("open").parse(u.get("view") ?? "open");
  const status = (u.get("status") ?? "").split(",").filter((x) => (TASK_STATUSES as readonly string[]).includes(x)) as (typeof TASK_STATUSES)[number][];
  const scope = scopeBiz(await getScope());
  const r = await listTasks(s, {
    view, status, assignee: u.get("assignee") ?? undefined, business: BIZ.safeParse(u.get("business")).data,
    due: z.enum(["overdue", "today", "tomorrow", "week", "none"]).safeParse(u.get("due")).data, label: u.get("label") ?? undefined,
    q: u.get("q") ?? undefined, sort: z.enum(["due", "created", "priority"]).safeParse(u.get("sort")).data,
    limit: Number(u.get("limit")) || undefined,
  }, taskScope(s, scope));
  return json(r);
});

const Body = z.object({
  /** Quick add text: parsed on the server with the same parser (chips the user removed come in `skip`). */
  quick: z.string().trim().max(500).optional(),
  skip: z.array(z.enum(["assignee", "due", "priority", "business", "ref"])).optional(),
  title: z.string().trim().min(1).max(300).optional(), description: z.string().max(20000).nullish(),
  business: BIZ.nullish(), dueAt: When.nullish(), remindAt: When.nullish(),
  priority: z.enum(TASK_PRIORITIES).optional(), status: z.enum(TASK_STATUSES).optional(),
  assigneeId: z.string().uuid().nullish(), contactId: z.string().uuid().nullish(), dealId: z.string().uuid().nullish(), orderId: z.string().uuid().nullish(),
  parentId: z.string().uuid().nullish(), needsReview: z.boolean().optional(), labels: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  draft: z.string().max(4000).nullish(), channel: z.enum(["whatsapp", "instagram", "telegram", "email", "sms", "phone"]).nullish(),
  watcherIds: z.array(z.string().uuid()).max(20).optional(),
  templateKey: z.string().max(80).optional(),
  sourceCommentId: z.string().uuid().optional(),
  entity: z.object({ type: z.string().max(40), id: z.string().max(80) }).optional(),
  clientKey: z.string().max(80).optional(),
});

/** POST /api/tasks — from quick add, the card, a template, a comment («Сделать задачей») or an object («Задача по этому объекту»). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  const { clientKey, quick, skip, sourceCommentId, entity, templateKey, ...b } = await parseBody(req, Body);
  const actor = userActor(s.userId);
  const r = await once(clientKey ? `task:${s.userId}:${clientKey}` : null, async () => {
    const input: Partial<TaskInput> = {
      ...b, dueAt: b.dueAt ? new Date(b.dueAt) : b.dueAt === null ? null : undefined, remindAt: b.remindAt ? new Date(b.remindAt) : null,
      business: (b.business ?? undefined) as Business | undefined,
    };
    if (quick) {
      const q = await resolveQuick(quick, s, { skip });
      Object.assign(input, {
        title: q.title || quick, assigneeId: input.assigneeId ?? q.assigneeId, dueAt: input.dueAt ?? q.dueAt ?? null,
        priority: input.priority ?? q.priority, business: input.business ?? q.business ?? null,
        contactId: input.contactId ?? q.contactId ?? null, orderId: input.orderId ?? q.orderId ?? null,
      });
    }
    // A staff member creates tasks for themselves unless they name someone (D-42: they see only their own).
    if (input.assigneeId === undefined && !sourceCommentId && !templateKey) input.assigneeId = s.userId;
    // «Задача по этому объекту»: the object must be readable by the author (404 hides other businesses / not-mine objects).
    if (entity) await loadTarget(s, entity);
    // «Сделать задачей» copies the comment text: only from a comment on an object the author can read.
    if (sourceCommentId) {
      const [c] = await db().select({ type: schema.comments.entityType, id: schema.comments.entityId }).from(schema.comments).where(eq(schema.comments.id, sourceCommentId));
      if (!c) throw new NotFound("Комментарий не найден: возможно, его удалили.");
      await loadTarget(s, c);
    }
    await assertLinks(s, { business: input.business, contactId: input.contactId, dealId: input.dealId, orderId: input.orderId });
    if (input.business) assertCan(s, "entity.write", { type: "task", business: input.business, ownerIds: { createdBy: s.userId } });
    const task = await withTx(async (tx) => {
      if (sourceCommentId) return createTaskFromComment(tx, sourceCommentId, actor, input);
      if (templateKey && !input.title) return createFromTemplate(tx, templateKey, { ...(entity ? entityLink(entity) : {}), ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) }, actor);
      if (!input.title) throw new z.ZodError([{ code: "custom", path: ["title"], message: "Напишите, что нужно сделать." }]);
      const full = { ...input, title: input.title, templateKey } as TaskInput;
      return entity ? createTaskForEntity(tx, entity, full, actor) : createTask(tx, full, actor);
    });
    return { task };
  });
  return json(r);
});
