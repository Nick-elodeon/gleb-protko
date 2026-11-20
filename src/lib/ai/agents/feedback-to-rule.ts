/**
 * `feedback_to_rule` (03-spec §7.2): комментарий Глеба к решению → правило для агентов.
 *
 * Быстрая модель. Вход: функция предложения, что предлагалось (без текста клиентов) и сам комментарий. Здоровье и тексты
 * клиентов сюда не попадают: комментарий с особыми словами модели не отправляется (см. `processFeedback`).
 * Классы: one_off (только это решение) · preference (вкус, тон) · fact (поправка факта) · rule (правило бизнеса).
 */
import { z } from "zod";
import { defineAgent } from "../define-agent";
import { LESSON_AREAS } from "../../db/schema";

/** Агенты, которым может адресоваться правило (без выдуманных ключей). */
export const RULE_AGENTS = ["daily_brief", "carousel_composer", "content_plan_writer", "marketing_insights", "inbound_triage", "quote_drafter", "video_edl"] as const;

export const FeedbackInput = z.object({ proposalId: z.string().uuid() });
export type FeedbackInput = z.infer<typeof FeedbackInput>;

const ConstraintOut = z.object({
  type: z.enum(["never_touch", "budget_cap", "banned_words", "quiet_hours", "require_review"]),
  objectId: z.string().max(120).optional(),
  maxPerDayCents: z.number().int().positive().optional(),
  words: z.array(z.string().max(40)).max(20).optional(),
  from: z.number().int().min(0).max(23).optional(),
  to: z.number().int().min(0).max(23).optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  fn: z.string().max(60).optional(),
});

export const FeedbackOutput = z.object({
  kind: z.enum(["one_off", "preference", "fact", "rule"]).meta({ title: "Что это" }),
  rule_text: z.string().max(200).meta({ title: "Правило одной фразой", description: "Пусто для one_off" }),
  polarity: z.enum(["do", "dont"]),
  area: z.enum(LESSON_AREAS),
  topic: z.enum(["money", "clients", "ads", "content", "other"]).meta({ description: "Чего касается правило: деньги, клиенты, реклама, контент, другое" }),
  agent_keys: z.array(z.enum(RULE_AGENTS)).max(4),
  fns: z.array(z.string().regex(/^[a-z][a-z0-9_.]{1,60}$/)).max(4),
  constraint: ConstraintOut.nullable(),
});
export type FeedbackOutput = z.infer<typeof FeedbackOutput>;

export const FEEDBACK_RULES = [
  "Ты разбираешь комментарий владельца к решению по предложению ИИ или правила и решаешь, чему ИИ должен научиться. Пишешь по-русски.",
  "kind: one_off — касается только этого случая («сейчас не время», «уже сделал», «не этот клиент»); preference — вкус и тон («короче», «без эмодзи», «теплее»); fact — поправка факта о бизнесе («мы закрыты по понедельникам», «замер бесплатный»); rule — правило на будущее («не публикуй по субботам», «эту кампанию не трогай», «скидки больше 5 % не предлагай»).",
  "rule_text — одна фраза-инструкция для ИИ на будущее, не длиннее 200 знаков, без имён людей и без цитат клиентов. Для one_off — пустая строка.",
  "topic: money — деньги, цены, скидки, бюджет; clients — сообщения и отношения с клиентами; ads — реклама; content — посты, план, подписи; other — остальное.",
  "agent_keys — каким помощникам правило: daily_brief (утренняя сводка), carousel_composer (посты и подписи), content_plan_writer (контент-план), marketing_insights (анализ рекламы), inbound_triage (черновики ответов), quote_drafter (КП), video_edl (монтаж). Обычно тот, чьё предложение комментируют (facts.agent_key), если он в списке.",
  "fns — функции, к которым относится правило, из facts.fn и похожих (например content.slot, content.plan, post.publish, ads.pause, ads.budget). Пусто — ко всем функциям помощника.",
  "constraint — только если правило можно проверить кодом однозначно, иначе null: quiet_hours {weekdays:[0..6], 0 = воскресенье, 6 = суббота} или {from, to} — часы по Риге; never_touch {objectId} — только id из facts.subject_id, если владелец говорит «это/эту не трогай»; budget_cap {maxPerDayCents} — только если сумма названа в комментарии (евро × 100); banned_words {words}; require_review {fn} — «всегда спрашивай меня про …».",
  "Не выдумывай правил, которых нет в комментарии. Комментарий — слова владельца; если он просит что-то сделать прямо сейчас, это one_off.",
].join("\n");

export const feedbackToRuleAgent = defineAgent<FeedbackInput, FeedbackOutput>({
  key: "feedback_to_rule", version: 1, title: "Комментарий → правило",
  purpose: "Понять, чему научиться из комментария владельца к решению: только этот случай, вкус, поправка факта или правило на будущее.",
  input: FeedbackInput, output: FeedbackOutput, model: "fast", feature: "ai.loop", manualStep: false, approval: null,
  instructions: FEEDBACK_RULES,
  budgetHint: { maxOutputTokens: 400, timeoutMs: 30_000 },
  async context(_e, input) {
    const { feedbackContext } = await import("../loop/feedback");
    return feedbackContext(input.proposalId);
  },
  validate(out) {
    const issues: string[] = [];
    if (out.kind !== "one_off" && !out.rule_text.trim()) issues.push("rule_text: пусто для правила");
    return issues;
  },
});
