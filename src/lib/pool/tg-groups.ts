/**
 * Team materials group (owner, 01.12): a Telegram group (or a channel, or one topic of a forum group) where every employee
 * drops photos and videos. Everything sent there goes to the material pool of the panel; the brand is chosen at upload:
 *  - the group / topic is bound to one brand (`/materials polar`, `/materials homestory`), or
 *  - the caption says #polar / #homestory, or
 *  - the bot asks under the batch: [Polar] [HomeStory] — anyone in the group can answer (the group is the owner's).
 * Only a linked owner (or someone with `pool.write`) can connect or disconnect a group.
 */
import type { Business } from "../db/schema";
import { getSetting, setSetting } from "../settings";
import type { TgMessage } from "../tgpult/types";
import * as tgm from "../telegram";

export type IntakeChat = { chatId: string; thread: number | null; title: string; business: Business | null; addedBy: string | null; at: string };

export async function intakeChats(): Promise<IntakeChat[]> {
  const s = await getSetting("pool.groups").catch(() => null);
  return (s?.chats ?? []) as IntakeChat[];
}

/** The registration that covers this message: the exact topic first, then the whole chat. */
export async function intakeChatFor(chatId: string, thread: number | null | undefined): Promise<IntakeChat | null> {
  const all = (await intakeChats()).filter((c) => c.chatId === chatId);
  return all.find((c) => thread != null && c.thread === thread) ?? all.find((c) => c.thread == null) ?? null;
}

export async function registerIntakeChat(c: Omit<IntakeChat, "at">): Promise<void> {
  const rest = (await intakeChats()).filter((x) => !(x.chatId === c.chatId && x.thread === c.thread));
  await setSetting("pool.groups", { chats: [...rest, { ...c, at: new Date().toISOString() }] });
}

export async function unregisterIntakeChat(chatId: string, thread: number | null): Promise<boolean> {
  const all = await intakeChats();
  const rest = thread == null ? all.filter((x) => x.chatId !== chatId) : all.filter((x) => !(x.chatId === chatId && x.thread === thread));
  if (rest.length === all.length) return false;
  await setSetting("pool.groups", { chats: rest });
  return true;
}

/** #polar / #homestory (and the usual short and Russian spellings) in a caption. */
export function businessFromText(text: string | null | undefined): Business | null {
  const t = (text ?? "").toLowerCase();
  if (/#\s*(polar|pol|прк|полар|поляр)(?![\p{L}\p{N}])/u.test(t)) return "polar";
  if (/#\s*(homestory|home|hs|хоумстори|хоум)(?![\p{L}\p{N}])/u.test(t)) return "homestory";
  return null;
}

/** `/materials`, `/materials@bot polar` … → the argument (polar / homestory / ask / off) or null when it is not this command. */
export function materialsCommand(text: string | undefined): "polar" | "homestory" | "ask" | "off" | null {
  const m = /^\/(materials|материалы)(?:@\w+)?(?:\s+(\S+))?\s*$/iu.exec((text ?? "").trim());
  if (!m) return null;
  const a = (m[2] ?? "").toLowerCase();
  if (!a || a === "ask" || a === "оба" || a === "both") return "ask";
  if (/^(off|stop|выкл|стоп)$/u.test(a)) return "off";
  return businessFromText(`#${a}`) ?? "ask";
}

export const BRAND_LABEL: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };

/** Reply in the same topic, as a reply to the message that brought the files. */
export function replyExtra(m: TgMessage): Record<string, unknown> {
  return { reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true }, ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}) };
}

/** Whether the bot can see photos in the group: an admin, or privacy mode off. */
export async function botSeesEverything(chatId: string): Promise<boolean> {
  try {
    const me = await tgm.tg<{ id: number; can_read_all_group_messages?: boolean }>("getMe", {});
    if (me.can_read_all_group_messages) return true;
    const cm = await tgm.tg<{ status?: string }>("getChatMember", { chat_id: chatId, user_id: me.id });
    return cm.status === "administrator" || cm.status === "creator";
  } catch { return false; }
}

export const brandButtons = (collectionId: string) => [[
  { text: "Polar", callback_data: `pg:p:${collectionId}` },
  { text: "HomeStory", callback_data: `pg:h:${collectionId}` },
]];
