import type Anthropic from "@anthropic-ai/sdk";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { anthropic } from "./ai";
import { env } from "./env";
import { db, schema } from "./db";
import { periodMetrics } from "./metrics";
import { createPost, upcoming, FORMAT_LABEL } from "./posts";
import { weeklyReport } from "./reports";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

/**
 * "Джарвис": natural-language command layer over the system.
 * Used by Telegram text/voice messages, the web command bar and the
 * ElevenLabs voice agent (server tools → /api/assistant/tools/[name]).
 * Deliberately has no tool that publishes without human approval.
 */

export type ToolCtx = { chatId?: string | null; userId?: string | null };

export const toolDefs: Anthropic.Tool[] = [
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
  switch (name) {
    case "get_stats": {
      const r = periodRange(String(input.period ?? "week"));
      const m = await periodMetrics(r.from, r.to);
      return JSON.stringify({
        period: input.period, bookings: m.bookings, firstVisits: m.firstVisits, revenueEur: Math.round(m.revenue),
        adSpendEur: Math.round(m.adSpend), adLeads: m.adLeads, costPerLead: m.cpl, igViews: m.views, published: m.published,
      });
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
      const [h] = await db().insert(schema.hypotheses).values({
        title: String(input.title), ifThen: String(input.if_then ?? ""), metric: String(input.metric ?? ""), target: String(input.target ?? ""),
        status: input.if_then ? "hypothesis" : "idea",
      }).returning();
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
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: text }];
  const system =
    "Ты «Джарвис» — голосовой и текстовый помощник владельца Polar Recovery Club. Отвечай по-русски, коротко (1–4 предложения), как в мессенджере. " +
    "Используй инструменты, чтобы получить данные или выполнить действие. Не выдумывай цифры. Публиковать без одобрения нельзя — контент уходит на согласование. " +
    `Сегодня ${formatInTimeZone(new Date(), env().TZ_BUSINESS, "yyyy-MM-dd, EEEE")}.`;
  for (let step = 0; step < 5; step++) {
    const res = await anthropic().messages.create({ model: env().ANTHROPIC_MODEL, max_tokens: 800, system, tools: toolDefs, messages });
    if (res.stop_reason !== "tool_use") {
      return res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim() || "Готово.";
    }
    messages.push({ role: "assistant", content: res.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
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

/** Owner user id for a Telegram chat (links bot actions to a person). */
export async function userForChat(chatId: string) {
  const [u] = await db().select().from(schema.users).where(eq(schema.users.telegramChatId, chatId));
  return u ?? null;
}
