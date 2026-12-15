/**
 * Telegram intent «смета» (HomeStory): a voice note (already transcribed by the bot, the same path as typing) or a text that
 * starts with «смета» / «tāme» / «#смета» — or plainly describes windows with sizes and curtains — becomes a draft estimate.
 * The bot answers with the number, positions and total and a button to open it in the panel. Nothing goes to the client.
 */
import type { Session } from "../auth";
import type { User } from "../db/schema";
import { userActor } from "../mutate";
import { fmtMoney } from "../money";
import type { Locale } from "@/i18n";
import { tr } from "../tgpult/strings";
import { calcEstimate } from "./calc";
import { parseToDoc } from "./parse";
import { calcContext, canWriteEstimates, createEstimate } from "./service";

const KEYWORD = /^\s*(?:#?\s*(?:смет[аеуы]|расч[её]т\s+сметы|tāme|tame|estimate)|сделай\s+смету|посчитай\s+смету)(?![\p{L}])[\s,.:;—-]*/iu;
const SIZE = /\d+(?:[.,]\d+)?\s*(?:[x×х*]|на)\s*\d+(?:[.,]\d+)?/iu;
const CURTAIN = /тюль|штор|портьер|плотн|блэкаут|карниз|жалюзи|римск|yildiz|blek|deko|peri|aizkar|tills|žalūzij|karnīz/iu;

/** Pure: is this text an estimate request, and the text without the keyword. Polar never: the caller checks the business. */
export function estimateIntent(text: string): { match: boolean; explicit: boolean; body: string } {
  const m = KEYWORD.exec(text);
  if (m) return { match: true, explicit: true, body: text.slice(m[0].length).trim() };
  // Without the keyword: a dictated measurement — a size «2.4 на 2.6» and a curtain word, not a question.
  const implicit = SIZE.test(text) && CURTAIN.test(text) && !/\?\s*$/.test(text);
  return { match: implicit, explicit: false, body: text.trim() };
}

export type BotEstimateReply = { html: string; path: string | null };

/** Create the draft. Rights: the same as on the site (HomeStory, owner / manager). */
export async function estimateFromBot(o: { user: User; session: Session; text: string; via: "voice" | "text"; locale: Locale }): Promise<BotEstimateReply> {
  const L = o.locale;
  if (!canWriteEstimates(o.session)) return { html: tr(L, "estimate.noRights"), path: null };
  const { body } = estimateIntent(o.text);
  if (body.length < 3) return { html: tr(L, "estimate.empty"), path: null };
  const { rules, catalog } = await calcContext();
  const p = await parseToDoc(body, { rules, catalog, actor: userActor(o.user.id) });
  const e = await createEstimate({ doc: p.doc, source: o.via === "voice" ? "voice" : "telegram", sourceText: body }, { id: o.user.id });
  const { captureDraft } = await import("./learn");
  await captureDraft(e.id, { sourceText: body, doc: e.doc, lessonIds: p.lessonIds }).catch((err) => console.error("[estimate-learn] capture", (err as Error).message));
  const r = calcEstimate(e.doc, rules, catalog);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = e.doc.positions.slice(0, 8).map((pos, i) => {
    const pr = r.positions[i];
    const size = pos.width && pos.height ? ` ${String(pos.width).replace(".", ",")}×${String(pos.height).replace(".", ",")}` : "";
    const fab = pos.blocks.map((b) => b.lines.fabric.name).filter(Boolean).join(" + ");
    return `• ${esc(pos.room || `#${i + 1}`)}${size}${fab ? ` — ${esc(fab)}` : ""}: <b>${fmtMoney(pr.total, { decimals: "always" })}</b>`;
  });
  const warn = r.warnings.length ? `\n${tr(L, "estimate.check", { n: r.warnings.length })}` : "";
  const how = p.mode === "simple" ? `\n<i>${esc(p.reasonText ?? "")} ${tr(L, "estimate.simple")}</i>` : "";
  const asm = p.assumptions.length ? `\n\n${tr(L, "estimate.assumed")}\n${p.assumptions.slice(0, 6).map((a) => `• ${esc(a)}`).join("\n")}${p.assumptions.length > 6 ? `\n…` : ""}` : "";
  const html = `${tr(L, "estimate.created", { number: e.number })}\n${lines.join("\n")}\n${tr(L, "estimate.total", { total: fmtMoney(r.totalWithDiscount, { decimals: "always" }) })}${warn}${how}${asm}`;
  return { html, path: `/orders/estimates/${e.id}` };
}
