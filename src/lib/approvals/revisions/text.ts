/**
 * Версия 2 для карточек, где главное — текст: подпись поста, ответ или напоминание клиенту, текст рассылки, инструкция
 * «Сделайте сами» в рекламе. ИИ переписывает ровно то, о чём просит комментарий; чисел, цен и ссылок не добавляет (проверка кодом).
 *
 * Клиенты Polar (S9): текст их переписки в ИИ не уходит никогда. Для Polar версию 2 можно сделать ТОЛЬКО у шаблона
 * (`payload.template` с подстановками {имя}, {дата}…): модель видит шаблон без данных клиента, подстановки код делает сам
 * после ответа. Ответ на конкретное сообщение клиента Polar переписывает человек.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Approval } from "@/lib/db/schema";
import { defineAgent } from "@/lib/ai/define-agent";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { fillTemplate } from "@/lib/crm/constants";
import { t as tl } from "@/i18n";
import { postName } from "../describe";
import { hash, postFingerprint } from "../registry";
import { refuse, type PrepareOutcome, type RevisionHandler } from "./types";

const MAX_TEXT = 2200;

export const ReviseInput = z.object({ approvalId: z.string().uuid(), comment: z.string().max(2000) });
export type ReviseInput = z.infer<typeof ReviseInput>;
export const ReviseOutput = z.object({
  text: z.string().min(1).max(MAX_TEXT).meta({ title: "New text", description: "See the field name; answer in the language of the owner comment" }),
  changes: z.string().max(160).meta({ title: "What changed", description: "See the field name; answer in the language of the owner comment" }),
});
export type ReviseOutput = z.infer<typeof ReviseOutput>;

export const REVISE_RULES = [
  "You rewrite ONE text of an approval card by the owner's comment. The text is a post caption, a reply or reminder to a client, a mailing text or a self-service instruction.",
  "Write in the language of the original text. Do exactly what the comment asks and keep everything else: meaning, tone, structure, emoji, paragraphs.",
  "Never add numbers, prices, dates, phone numbers or links that are not in the original text or in the comment. Never promise anything new.",
  "Placeholders in curly braces (for example the name or the date) are filled in by the system: keep every one of them exactly as it is.",
  "Rules of the owner (facts.owner_rules), if present, are mandatory. Return the whole text, not only the changed place.",
  "In `changes` write one short sentence in Russian: what was changed.",
].join("\n");

/**
 * Число в тексте: цифры, тысячи через пробел / неразрывный пробел (ровно по три цифры: «1 500», «15 000»), дробная часть через запятую или
 * точку («12,5», «0.5»). «2, 15» — два числа (после запятой пробел), «15 %» — одно.
 */
const NUMBERS = /\d+(?:[ \u00A0\u202F]\d{3}(?!\d))*(?:[.,]\d+)?/g;
const LINKS = /https?:\/\/\S+|www\.\S+/gi;
const PLACEHOLDERS = /\{[^{}\s]{1,30}\}/g;
/** Значение числа как ключ сравнения: «1 500» = «1500», «12,5» = «12.5». Целое с ведущим нулём («07», «0001») сравнивается как написано. */
export function numberKey(raw: string): string {
  const t = raw.replace(/[ \u00A0\u202F]/g, "").replace(",", ".");
  if (/^0\d+$/.test(t)) return t;
  const v = Number(t);
  return Number.isFinite(v) ? String(v) : t;
}
/** Все числа текста по значению (ключи `numberKey`). */
export const numbersOf = (s: string): Set<string> => new Set((s.match(NUMBERS) ?? []).map(numberKey));
/** Есть ли в тексте ровно это число (по значению, а не по цифрам: 21.5 не найдётся в «2, 15», 1.25 — в «12,5»). */
export const hasNumber = (s: string, n: number): boolean => numbersOf(s).has(String(n));
/** Прежнее имя: теперь числа по значению. */
export const digitsOf = numbersOf;
const placeholdersOf = (s: string) => (s.match(PLACEHOLDERS) ?? []).sort().join("|");

/** Чистая проверка ответа модели: ничего нового в числах и ссылках, подстановки на месте, текст действительно другой. */
export function validateRevision(out: ReviseOutput, current: string, comment: string): string[] {
  const issues: string[] = [];
  const allowed = new Set([...digitsOf(current), ...digitsOf(comment)]);
  const fresh = [...digitsOf(out.text)].filter((d) => !allowed.has(d));
  if (fresh.length) issues.push(tl("decisions.revise.issueNewNumbers", { list: fresh.slice(0, 3).join(", ") }));
  const links = new Set([...(current + " " + comment).matchAll(LINKS)].map((m) => m[0]));
  const newLinks = [...out.text.matchAll(LINKS)].map((m) => m[0]).filter((l) => !links.has(l));
  if (newLinks.length) issues.push(tl("decisions.revise.issueNewLink"));
  if (placeholdersOf(out.text) !== placeholdersOf(current)) issues.push(tl("decisions.revise.issuePlaceholders"));
  if (out.text.trim() === current.trim()) issues.push(tl("decisions.revise.issueUnchanged"));
  return issues;
}

type Vars = Record<string, string | number | undefined>;
type Target = {
  /** Что видит модель (шаблон или текст). */
  text: string; language: string | null; contactIds?: string[]; rules: string[]; classes: ("C0" | "C1" | "C2")[];
  /** Для шаблона: чем заполнить подстановки. */
  template?: { vars: Vars };
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strVars = (v: unknown): Vars => (isPlainObject(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "string" || typeof x === "number")) as Vars : {});
const livePayload = (a: Approval) => ({ ...a.payload, ...(a.editedPayload ?? {}) }) as Record<string, unknown>;

/** Карточка «Сделайте сами» в рекламе: только инструкция (summary); действие и цифры в ней задаёт код. */
export const isSelfDoAds = (a: Pick<Approval, "kind" | "payload">) => /^ads\./.test(a.kind) && (a.payload as { selfDo?: unknown }).selfDo === true;

/** Текст карточки, который можно переделать, и что можно передавать модели. */
export async function loadTarget(a: Approval): Promise<Target | null> {
  if (a.kind === "post.publish" && a.entityType === "post" && a.entityId) {
    const [p] = await db().select({ caption: schema.posts.caption, language: schema.posts.language }).from(schema.posts).where(eq(schema.posts.id, a.entityId));
    if (!p) return null;
    const { lessonsFor } = await import("@/lib/ai/loop");
    const rules = (await lessonsFor("carousel_composer", a.business, "post.caption").catch(() => [])).map((r) => r.rule);
    return { text: p.caption, language: p.language, rules, classes: ["C0", "C1"] };
  }
  if (a.kind === "message.send") {
    const pl = livePayload(a);
    if (typeof pl.template === "string" && pl.template.trim()) return { text: pl.template, language: typeof pl.language === "string" ? pl.language : null, rules: [], classes: ["C1"], template: { vars: strVars(pl.vars) } };
    if (a.business === "homestory" && a.entityType === "conversation" && a.entityId) {
      const [conv] = await db().select({ contactId: schema.conversations.contactId }).from(schema.conversations).where(eq(schema.conversations.id, a.entityId));
      return { text: String(pl.text ?? ""), language: null, contactIds: conv ? [conv.contactId] : undefined, rules: [], classes: ["C1", "C2"] };
    }
    return null;
  }
  if (a.kind === "campaign.send" && a.entityType === "campaign" && a.entityId) {
    const [c] = await db().select({ text: schema.campaigns.text, status: schema.campaigns.status }).from(schema.campaigns).where(eq(schema.campaigns.id, a.entityId));
    return c && c.status === "draft" ? { text: c.text, language: null, rules: [], classes: ["C1"], template: { vars: {} } } : null;
  }
  if (isSelfDoAds(a)) return { text: a.summary, language: null, rules: [], classes: ["C1"] };
  return null;
}

/** Видов, где текст можно переделать (синхронно, для ленты). Точный ответ с причиной — `refusal`. */
export function textKind(a: Pick<Approval, "kind" | "payload" | "business">): boolean {
  if (a.kind === "post.publish" || a.kind === "campaign.send") return true;
  if (a.kind === "message.send") return a.business === "homestory" || typeof (a.payload as { template?: unknown }).template === "string";
  return isSelfDoAds(a);
}

export const reviseAgent = defineAgent<ReviseInput, ReviseOutput>({
  key: "card_reviser", version: 2, title: "Card version 2 from a comment",
  purpose: "Rewrite the text of an approval card the way the owner asks in the comment.",
  input: ReviseInput, output: ReviseOutput, model: "fast", feature: "revision", manualStep: false, approval: null,
  instructions: REVISE_RULES,
  budgetHint: { maxOutputTokens: 900, timeoutMs: 40_000 },
  async context(_e, input) {
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, input.approvalId));
    const t = a ? await loadTarget(a) : null;
    if (!a || !t) throw new Error(tl("decisions.revise.kartochkuNelzyaPeredelat"));
    return {
      business: a.business, classes: t.classes, contactIds: t.contactIds,
      specialCategory: textHasSpecialCategory(input.comment) || textHasSpecialCategory(t.text),
      facts: { kind: a.kind, language: t.language, current_text: t.text, owner_comment: input.comment.slice(0, 600), ...(t.rules.length ? { owner_rules: t.rules } : {}) },
    };
  },
  validate(out, ctx) {
    return validateRevision(out, String(ctx.facts.current_text ?? ""), String(ctx.facts.owner_comment ?? ""));
  },
});

const shortTitle = (s: string) => (s.length > 90 ? `${s.slice(0, 89)}…` : s);
const sha = (v: string) => hash(v).slice(0, 12);

export const textHandler: RevisionHandler = {
  kinds: ["post.publish", "message.send", "campaign.send", "ads.pause", "ads.keyword_pause", "ads.resume", "ads.budget", "ads.negative", "ads.keyword"],

  async refusal(a) {
    if (a.kind === "message.send" && a.business !== "homestory" && typeof livePayload(a).template !== "string") return tl("decisions.revise.refusePolarReply");
    if (a.kind === "campaign.send") {
      const [c] = a.entityId ? await db().select({ status: schema.campaigns.status }).from(schema.campaigns).where(eq(schema.campaigns.id, a.entityId)) : [];
      if (!c || c.status !== "draft") return tl("decisions.revise.refuseCampaignSent");
    }
    if (a.kind.startsWith("ads.") && !isSelfDoAds(a)) return tl("decisions.revise.refuseAdsAction");
    if (!textKind(a)) return tl("decisions.revise.refuseNoText");
    return null;
  },

  async prepare(a, comment): Promise<PrepareOutcome> {
    const target = await loadTarget(a);
    if (!target) return refuse(tl("decisions.revise.refuseNoText"));
    if (textHasSpecialCategory(comment) || textHasSpecialCategory(target.text)) return refuse(tl("decisions.revise.refuseHealth"));
    // S9: ответ человеку, который ещё и клиент Polar, ИИ не переделывает; шаблон без данных клиента — можно (модель видит только его).
    if (!target.template) {
      const { polarTextBlocked } = await import("@/lib/ai/polar-text");
      if (await polarTextBlocked({ contactIds: target.contactIds })) return refuse(tl("decisions.revise.refusePolarClient"));
    }
    const { runAgent } = await import("@/lib/ai/run-agent");
    const { SYSTEM } = await import("@/lib/mutate");
    const r = await runAgent<ReviseInput, ReviseOutput>("card_reviser", { type: "approval", id: a.id }, { approvalId: a.id, comment }, SYSTEM, {
      idempotencyKey: `revise:${a.id}:${sha(comment)}`, business: a.business, noManualStep: true,
    });
    const badAnswer = tl("decisions.revise.badAnswer");
    if (r.mode !== "ai" && (r.reason === "ai_failed" || r.issues?.length)) return { ok: false, code: "bad_answer", message: badAnswer };
    if (r.mode !== "ai" || !r.output) return { ok: false, code: "ai_unavailable", message: tl("decisions.revise.aiUnavailable", { reason: r.reasonText ?? tl("decisions.revise.noAnswer") }) };
    const text = r.output.text.trim();
    if (validateRevision({ ...r.output, text }, target.text, comment).length) return { ok: false, code: "bad_answer", message: badAnswer };
    const changes = r.output.changes || tl("decisions.revise.textChanged");
    // шаблон: подстановки заполняет код
    const shown = target.template ? fillTemplate(text, target.template.vars) : text;
    const wasShown = target.template ? fillTemplate(target.text, target.template.vars) : target.text;
    const base = { aiRunId: r.runId, changes };

    if (a.kind === "post.publish" && a.entityId) {
      const name = postName({ caption: text });
      const title = shortTitle(a.preview.manual === true ? tl("decisions.revise.postTitleManual", { name }) : tl("decisions.revise.postTitle", { name }));
      return {
        ok: true, plan: {
          ...base, title, was: { title: a.title, text: target.text }, now: { title, text: shown }, preview: { ...a.preview, text: shown, name },
          async apply(tx) {
            const [p] = await tx.update(schema.posts).set({ caption: text, updatedAt: new Date() }).where(eq(schema.posts.id, a.entityId!)).returning();
            return p ? postFingerprint(p) : undefined;
          },
        },
      };
    }
    if (a.kind === "campaign.send" && a.entityId) {
      return {
        ok: true, plan: {
          ...base, title: a.title, was: { title: a.title, text: wasShown }, now: { title: a.title, text: shown }, preview: { ...a.preview, text: shown },
          async apply(tx) {
            const [c] = await tx.update(schema.campaigns).set({ text }).where(eq(schema.campaigns.id, a.entityId!)).returning();
            return c ? hash([c.status, c.text, c.segment, c.channel]) : undefined;
          },
        },
      };
    }
    if (a.kind === "message.send") {
      return {
        ok: true, plan: {
          ...base, title: a.title, was: { title: a.title, text: wasShown }, now: { title: a.title, text: shown },
          payload: { ...a.payload, ...(target.template ? { template: text } : {}), text: shown }, preview: { ...a.preview, text: shown },
        },
      };
    }
    // реклама «Сделайте сами»: меняется только инструкция
    return { ok: true, plan: { ...base, title: a.title, summary: shown, was: { title: a.title, text: a.summary }, now: { title: a.title, text: shown } } };
  },
};
