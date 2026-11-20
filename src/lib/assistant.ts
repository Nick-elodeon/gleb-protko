import type { AiMessageParam, AiTool, AiToolResultBlockParam } from "./ai/client";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { callModel } from "./ai/gateway";
import { Masker } from "./ai/mask";
import { env } from "./env";
import { db, schema } from "./db";
import { periodMetrics } from "./metrics";
import type { Session } from "./auth";
import { can } from "./auth/can";
import { adScope } from "./ads/repo";
import { adSpend, costPerLead, crmLeads, received, type Num } from "./numbers";
import { daysBetween, rangeLabel, type NumRange } from "./numbers/period";
import { createPost, upcoming, FORMAT_LABEL } from "./posts";
import { weeklyReport } from "./reports";
import { withTx, userActor } from "./mutate";
import { createIdea, stripIdeaPrefix } from "./lab";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

/**
 * "Джарвис": natural-language command layer over the system.
 * Used by Telegram text/voice messages, the web command bar and the
 * ElevenLabs voice agent (server tools → /api/assistant/tools/[name]).
 * Deliberately has no tool that publishes without human approval.
 */

/**
 * `session` — who asks (the rights of the role are the rights of the assistant, S6); without it only `userId` is known and the session
 * is read from the database; with neither, nothing about money or content is allowed. `readOnly` — the voice webhook: only reading tools.
 */
export type ToolCtx = { chatId?: string | null; userId?: string | null; session?: Session | null; readOnly?: boolean };

/** Tools that only read. The voice webhook (a secret in a header) may call nothing else. */
export const READ_TOOLS: ReadonlySet<string> = new Set(["get_stats", "list_upcoming"]);

async function sessionOf(ctx: ToolCtx): Promise<Session | null> {
  if (ctx.session) return ctx.session;
  if (!ctx.userId) return null;
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, ctx.userId));
  if (!u || !u.active) return null;
  return (await import("./auth")).sessionFromUser(u);
}

const deny = (what: string) => JSON.stringify({ error: `Недоступно: ${what}. Скажите об этом, не называйте цифр и не выдумывайте.` });

export const toolDefs: AiTool[] = [
  {
    name: "get_stats",
    description: "Ключевые цифры: записи, первые визиты, выручка, расход и лиды рекламы, просмотры Instagram за период.",
    input_schema: { type: "object", properties: { period: { type: "string", enum: ["today", "yesterday", "week", "month"] } }, required: ["period"] },
  },
  {
    name: "list_upcoming",
    description: "Что запланировано к публикации в ближайшие дни.",
    input_schema: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 30 } } },
  },
  {
    name: "create_content",
    description: "Создать контент из последних загруженных материалов. Результат придёт на согласование (ничего не публикуется без одобрения).",
    input_schema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["story", "post", "carousel", "reel"] },
        brief: { type: "string", description: "о чём контент, своими словами владельца" },
        latest_assets: { type: "integer", minimum: 0, maximum: 10, description: "сколько последних фото/видео использовать (0 — без материалов)" },
        language: { type: "string", enum: ["lv", "ru", "en"] },
      },
      required: ["format", "brief"],
    },
  },
  {
    name: "add_hypothesis",
    description: "Добавить гипотезу или идею в лабораторию.",
    input_schema: {
      type: "object",
      properties: { title: { type: "string" }, if_then: { type: "string" }, metric: { type: "string" }, target: { type: "string" } },
      required: ["title"],
    },
  },
  {
    name: "weekly_report",
    description: "Сформировать и прислать отчёт за прошлую неделю.",
    input_schema: { type: "object", properties: {} },
  },
];

function periodRange(p: string) {
  const now = new Date();
  const startOfDay = (d: Date) => fromZonedTime(`${formatInTimeZone(d, env().TZ_BUSINESS, "yyyy-MM-dd")}T00:00:00`, env().TZ_BUSINESS);
  const today = startOfDay(now);
  if (p === "today") return { from: today, to: new Date(today.getTime() + 86_400_000) };
  if (p === "yesterday") return { from: new Date(today.getTime() - 86_400_000), to: today };
  if (p === "month") return { from: new Date(today.getTime() - 30 * 86_400_000), to: new Date(today.getTime() + 86_400_000) };
  return { from: new Date(today.getTime() - 7 * 86_400_000), to: new Date(today.getTime() + 86_400_000) };
}

export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolCtx): Promise<string> {
  if (ctx.readOnly && !READ_TOOLS.has(name)) return deny("голосовой помощник только читает данные");
  // What the role may not do, the assistant may not do either (S6): content and ideas need the content right, the report carries money.
  if (name === "create_content" || name === "add_hypothesis") {
    const sess = await sessionOf(ctx);
    if (!sess || !can(sess, "content.write")) return deny("нет права на контент и идеи");
  }
  if (name === "weekly_report") {
    const sess = await sessionOf(ctx);
    if (!sess || !can(sess, "finance.read")) return deny("в отчёте деньги, а у вас нет права «Финансы»");
  }
  switch (name) {
    case "get_stats": {
      const r = periodRange(String(input.period ?? "week"));
      const m = await periodMetrics(r.from, r.to);
      const sess = await sessionOf(ctx);
      const biz = sess?.businesses ?? [];
      const day = (d: Date) => formatInTimeZone(d, env().TZ_BUSINESS, "yyyy-MM-dd");
      const fromDay = day(r.from), toDay = day(new Date(r.to.getTime() - 1));
      const range: NumRange = { from: fromDay, to: toDay, days: daysBetween(fromDay, toDay), label: rangeLabel(fromDay, toDay), preset: "7d", through: "today" };
      const hidden: string[] = [];
      const out: Record<string, unknown> = { period: input.period, published: m.published, igViews: m.views };
      // Visits are Polar's: a person without Polar does not get them.
      if (biz.includes("polar")) { out.bookings = m.bookings; out.firstVisits = m.firstVisits; } else hidden.push("записи Polar");
      // Money only through `lib/numbers` and only with the right `finance.read`, only for the businesses of the session (S6).
      if (sess && can(sess, "finance.read") && biz.length) out.receivedEur = Math.round((((await received(biz, range)) as Num).value ?? 0) / 100);
      else hidden.push("деньги");
      if (sess && can(sess, "ads.read") && (biz.length || adScope(sess).unassigned)) {
        const scope = adScope(sess);
        const [sp, ld] = await Promise.all([adSpend(scope, range), crmLeads(scope, range, { fromAds: true })]);
        const cost = costPerLead(sp, ld);
        out.adSpendEur = Math.round((sp.value ?? 0) / 100); out.adLeads = ld.value ?? 0; out.costPerLead = cost.value != null ? Math.round(cost.value) / 100 : null;
      } else hidden.push("реклама");
      if (hidden.length) out.noAccess = `Нет доступа: ${hidden.join(", ")}${sess ? "" : " (Telegram не привязан к аккаунту: привяжите в профиле)"}. Не называй эти цифры.`;
      return JSON.stringify(out);
    }
    case "list_upcoming": {
      const rows = await upcoming(Number(input.days ?? 7));
      return JSON.stringify(rows.map((p) => ({ format: FORMAT_LABEL[p.format], at: p.scheduledAt?.toISOString(), caption: p.caption.slice(0, 80) })));
    }
    case "create_content": {
      const n = Number(input.latest_assets ?? 3);
      const kinds = input.format === "reel" ? ["video"] as const : ["image", "video"] as const;
      const ids = n > 0
        ? (await db().select({ id: schema.assets.id }).from(schema.assets)
            .where(and(inArray(schema.assets.kind, [...kinds]), ne(schema.assets.source, "render")))
            .orderBy(desc(schema.assets.createdAt)).limit(input.format === "reel" ? 1 : n)).map((a) => a.id)
        : [];
      const post = await createPost({
        format: input.format as "story", brief: String(input.brief ?? ""), assetIds: ids,
        language: (input.language as "lv") ?? undefined, telegramChatId: ctx.chatId ?? null, userId: ctx.userId ?? null,
      });
      return JSON.stringify({ ok: true, postId: post.id, assetsUsed: ids.length, note: "Превью придёт в Telegram на согласование" });
    }
    case "add_hypothesis": {
      // Wave 3: an idea card in the lab (the old `hypotheses` table is read-only history).
      const body = [input.if_then && `Гипотеза: ${String(input.if_then)}`, input.metric && `Метрика: ${String(input.metric)}`, input.target && `Цель: ${String(input.target)}`].filter(Boolean).join("\n");
      const h = await withTx((tx) => createIdea(tx, { title: stripIdeaPrefix(String(input.title ?? "")), body, sourceKind: "bot" }, userActor(ctx.userId)));
      return JSON.stringify({ ok: true, id: h.id });
    }
    case "weekly_report": {
      const text = await weeklyReport({ send: Boolean(ctx.chatId) });
      return text.replace(/<[^>]+>/g, "").slice(0, 1500);
    }
    default:
      return JSON.stringify({ error: `unknown tool ${name}` });
  }
}

export async function runAssistant(text: string, ctx: ToolCtx): Promise<string> {
  // M5-7: a request for a «retaliation» against a competitor is refused before any model sees it, and the refusal is journaled
  const refused = await (await import("./competitors/no-retaliation")).refuseRetaliation(text, { userId: ctx.userId, channel: ctx.chatId ? "telegram" : "web" });
  if (refused) return refused;
  const messages: AiMessageParam[] = [{ role: "user", content: text }];
  const system =
    "Ты — голосовой и текстовый помощник владельца Polar Recovery Club. Отвечай по-русски, коротко (1–4 предложения), как в мессенджере. " +
    "Используй инструменты, чтобы получить данные или выполнить действие. Не выдумывай цифры. Публиковать без одобрения нельзя — контент уходит на согласование. " +
    (await import("./competitors/no-retaliation")).NO_RETALIATION_PROMPT + " " +
    `Сегодня ${formatInTimeZone(new Date(), env().TZ_BUSINESS, "yyyy-MM-dd, EEEE")}.`;
  for (let step = 0; step < 5; step++) {
    // Through the AI gateway (3A): policy, budget, ai_runs row per call. Prompt and tools unchanged.
    const { message: res } = await callModel({ agentKey: "assistant", tier: "main", maxTokens: 800, system, tools: ctx.readOnly ? toolDefs.filter((t) => READ_TOOLS.has(t.name)) : toolDefs, messages, dataClasses: ["C1"], logInput: { step, text: step === 0 ? new Masker().text(text.slice(0, 500)) : undefined }, createdBy: ctx.userId ?? null });
    if (res.stop_reason !== "tool_use") {
      return res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim() || "Готово.";
    }
    messages.push({ role: "assistant", content: res.content });
    const results: AiToolResultBlockParam[] = [];
    for (const b of res.content) {
      if (b.type !== "tool_use") continue;
      let out: string;
      try {
        out = await runTool(b.name, b.input as Record<string, unknown>, ctx);
      } catch (e) {
        out = JSON.stringify({ error: (e as Error).message });
      }
      results.push({ type: "tool_result", tool_use_id: b.id, content: out });
    }
    messages.push({ role: "user", content: results });
  }
  return "Не получилось завершить команду — попробуй сформулировать иначе.";
}

/** User id for a Telegram chat (links bot actions to a person). Only active people: a disabled one is a stranger to the bot. */
export async function userForChat(chatId: string) {
  const [u] = await db().select().from(schema.users).where(and(eq(schema.users.telegramChatId, chatId), eq(schema.users.active, true)));
  return u ?? null;
}
