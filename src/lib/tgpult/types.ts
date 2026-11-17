/** Telegram update shapes used by the bot (moved out of bot.ts so that the pult modules can share them). */
export type TgFile = { file_id: string; file_size?: number; mime_type?: string; file_name?: string };
export type TgMessage = {
  message_id: number; chat: { id: number; type?: string }; from?: { id?: number; first_name?: string };
  /** Unix seconds (Telegram always sends it; optional here for hand-made test updates). */
  date?: number;
  /** A reply to a bot message: a reply to a notification becomes a comment (1C.4). */
  reply_to_message?: { message_id: number };
  text?: string; caption?: string; media_group_id?: string;
  photo?: TgFile[]; video?: TgFile; document?: TgFile; voice?: TgFile; audio?: TgFile; video_note?: TgFile;
};
export type TgCallback = {
  id: string; data?: string; message?: { chat: { id: number; type?: string }; message_id: number };
  /** The person who pressed the button (critic P0-4: rights follow the presser, not the chat). */
  from?: { id: number };
};

/** A private chat with the bot: Telegram's private chat id equals the user id, groups and channels are negative. */
export const isPrivateChat = (chat: { id: number | string; type?: string } | undefined | null): boolean =>
  !!chat && (chat.type ? chat.type === "private" : !String(chat.id).startsWith("-"));

/**
 * Critic P0-4: a button press counts only when the presser is the owner of the private chat the message is in. In a group
 * (or with a missing `from`) nobody acts as the linked user.
 */
export const pressedByChatOwner = (q: TgCallback): boolean =>
  !!q.from && !!q.message && isPrivateChat(q.message.chat) && String(q.from.id) === String(q.message.chat.id);
export type TgUpdate = { update_id: number; message?: TgMessage; callback_query?: TgCallback };

/** A file the user sent, remembered by Telegram `file_id` until it is attached somewhere. */
export type FileDesc = { fileId: string; name: string; mime: string; size: number };

/** Bots may download up to 20 MB from Telegram. */
export const MAX_BOT_DOWNLOAD = 20 * 1024 * 1024;
