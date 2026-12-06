/**
 * Channels of a unified-plan idea (pure): Instagram from the panel idea itself, Facebook and Threads from the analyst's drafts.
 * Threads drafts must pass the same rules as the Threads week (`threads-rules.ts`); a draft that breaks them is dropped and the
 * reason is kept for the plan note. Threads children are written as `content_ideas` rows of source `threads` (shape below), so
 * the Threads week studio reads them next to its own slot rows (those carry `details.threads.slot` instead of `planKey`).
 */
import { THREADS_WEEK, threadsRuleProblems, type ThreadsPostKind, type ThreadsRuleProblem, type ThreadsSlot } from "../threads-rules";
import { claimHit } from "../health-claims";
import { capEmojis, emojiCount, keepPostLines, stripDecorations } from "../threads-format";
import { facebookFormats, ideaThreadsKinds, instagramFormatOf, isOneOf, type IdeaNetwork, type PanelFormat } from "./taxonomy";
import type { IdeaChannel, IdeaEngineMeta, ThreadsChannel } from "./schema";

const clip = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/[ \t]+/g, " ").trim().slice(0, max) : "");
const asObject = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** A topic tag Threads accepts: 1–50 characters, no «#», «.» or «&». */
export function cleanTopicTag(value: unknown): string {
  return clip(value, 80).replace(/[#.&]/g, " ").replace(/\s+/g, " ").trim().slice(0, 50);
}

export type DroppedChannel = { network: IdeaNetwork; problems: ThreadsRuleProblem[] | ["EMPTY"] };

/** The analyst's Threads draft → a valid channel, or the rule problems that keep it out. */
export function threadsChannelOf(raw: unknown, business?: string | null): { channel: ThreadsChannel | null; problems: DroppedChannel["problems"] } {
  const o = asObject(raw);
  const kind = isOneOf(ideaThreadsKinds, o.kind) ? o.kind : null;
  // THR-FMT: the layout (lines, paragraphs, keycap list) is kept; at most one decorative emoji; over the limit only because of emojis → without them.
  let text = typeof o.text === "string" ? keepPostLines(capEmojis(o.text), 1000) : "";
  if (!kind || !text) return { channel: null, problems: ["EMPTY"] };
  const pollOptions = kind === "poll" && Array.isArray(o.pollOptions) ? [...new Set(o.pollOptions.map((x) => clip(x, 25)).filter(Boolean))].slice(0, 4) : null;
  const photoBrief = kind === "photo" ? clip(o.photoBrief, 300) || null : null;
  let problems = threadsRuleProblems({ text, kind, pollOptions, photoBrief }, business);
  if (problems.length === 1 && problems[0] === "TOO_LONG" && emojiCount(text) > 0) {
    const bare = stripDecorations(text);
    const again = threadsRuleProblems({ text: bare, kind, pollOptions, photoBrief }, business);
    if (!again.length) { text = bare; problems = again; }
  }
  if (problems.length) return { channel: null, problems };
  return {
    channel: { network: "threads", kind, text, topicTag: cleanTopicTag(o.topicTag), pollOptions: pollOptions && pollOptions.length >= 2 ? pollOptions : null, photoBrief, replyIdea: clip(o.replyIdea, 300) || null },
    problems: [],
  };
}

/**
 * All channels of one idea. Instagram is always there (the panel idea is an Instagram post of its format); Facebook and Threads only
 * when the network is allowed for the run and the analyst wrote a usable draft (a forced copy everywhere is worse than no channel).
 */
export function buildChannels(input: { format: PanelFormat; instagramText: string; facebook: unknown; threads: unknown; networks: readonly IdeaNetwork[]; business?: string | null }): { channels: IdeaChannel[]; dropped: DroppedChannel[] } {
  const channels: IdeaChannel[] = [{ network: "instagram", format: instagramFormatOf(input.format), text: clip(input.instagramText, 1200) }];
  const dropped: DroppedChannel[] = [];
  if (input.networks.includes("facebook") && input.facebook) {
    const fb = asObject(input.facebook);
    const text = clip(fb.text, 1200);
    // the same brand-claim rule as every text path (Polar health / pressure): such a draft is not kept
    if (text && claimHit(input.business, text)) dropped.push({ network: "facebook", problems: ["BRAND_CLAIM"] as DroppedChannel["problems"] });
    else if (text) channels.push({ network: "facebook", format: isOneOf(facebookFormats, fb.format) ? fb.format : "post", text });
  }
  if (input.networks.includes("threads") && input.threads) {
    const r = threadsChannelOf(input.threads, input.business);
    if (r.channel) channels.push(r.channel);
    else dropped.push({ network: "threads", problems: r.problems });
  }
  return { channels, dropped };
}

/** Panel format + format plan → the Instagram text: the caption, or for reels and stories the shooting brief. */
export function instagramTextOf(format: PanelFormat, caption: string, plan: { reel?: { sec: number; shot: string; onscreen: string }[]; story?: { frame: number; text: string }[] } | null | undefined): string {
  if (format === "reel" && plan?.reel?.length) return plan.reel.map((b) => `${b.sec} с — ${b.shot}${b.onscreen ? ` · текст: ${b.onscreen}` : ""}`).join("\n");
  if (format === "story" && plan?.story?.length) return plan.story.map((f) => `Кадр ${f.frame}: ${f.text}`).join("\n");
  return caption;
}

// ---------------------------------------------------------------------------------------------------------------------
// Threads children of a unified plan

/** What a Threads child row keeps in `details.threads` (the Threads week studio reads exactly this). */
export type ThreadsPlanDetails = {
  weekStart: string; planKey: string; origin: "plan"; kind: ThreadsPostKind; hook: string; text: string; topicTag: string;
  pollOptions?: string[]; photoBrief?: string; replyIdea?: string; ie?: IdeaEngineMeta;
  /** The unified-plan idea this post belongs to. */
  ideaId?: string;
};

const pad = (n: number) => String(n).padStart(2, "0");
const utcOf = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
const ymdOf = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
/** Monday (YYYY-MM-DD) of a calendar day. */
export const weekStartOf = (ymd: string) => { const d = utcOf(ymd); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return ymdOf(d); };
const dayIndexOf = (ymd: string) => (utcOf(ymd).getUTCDay() + 6) % 7;

/**
 * Day and time of a Threads child: the week rhythm slot of its kind on the parent's day, else any free slot that day, else the first
 * free slot of its kind in the week, else 09:00 on the parent's day (Sunday has no slots). `used` holds `weekStart|key` taken already.
 */
export function threadsSlotFor(parentDate: string, kind: ThreadsPostKind, used: Set<string>, week: readonly ThreadsSlot[] = THREADS_WEEK): { weekStart: string; date: string; time: string; slotKey: string | null } {
  const weekStart = weekStartOf(parentDate), day = dayIndexOf(parentDate);
  const free = week.filter((s) => !used.has(`${weekStart}|${s.key}`));
  const slot = free.find((s) => s.day === day && s.kind === kind) ?? free.find((s) => s.day === day) ?? free.find((s) => s.kind === kind) ?? null;
  if (!slot) return { weekStart, date: parentDate, time: "09:00", slotKey: null };
  used.add(`${weekStart}|${slot.key}`);
  const d = utcOf(weekStart); d.setUTCDate(d.getUTCDate() + slot.day);
  return { weekStart, date: ymdOf(d), time: slot.time, slotKey: slot.key };
}

export function threadsChildDetails(ch: ThreadsChannel, o: { weekStart: string; planKey: string; hook: string; ideaId?: string; ie?: IdeaEngineMeta }): ThreadsPlanDetails {
  return {
    weekStart: o.weekStart, planKey: o.planKey, origin: "plan", kind: ch.kind, hook: o.hook.slice(0, 140), text: ch.text, topicTag: ch.topicTag,
    ...(ch.pollOptions?.length ? { pollOptions: ch.pollOptions } : {}), ...(ch.photoBrief ? { photoBrief: ch.photoBrief } : {}), ...(ch.replyIdea ? { replyIdea: ch.replyIdea } : {}),
    ...(o.ie ? { ie: o.ie } : {}), ...(o.ideaId ? { ideaId: o.ideaId } : {}),
  };
}
