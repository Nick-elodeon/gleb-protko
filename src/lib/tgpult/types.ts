/** Telegram update shapes used by the bot (moved out of bot.ts so that the pult modules can share them). */
export type TgFile = { file_id: string; /** Stable between bots and time: the key of duplicate detection (M1-6). */ file_unique_id?: string; file_size?: number; mime_type?: string; file_name?: string; width?: number; height?: number; duration?: number };
/** `forward_origin` of the Bot API 7+ (and the legacy `forward_*` fields): where a forwarded message came from. */
export type TgForwardOrigin = { type: "user" | "hidden_user" | "chat" | "channel"; sender_user?: { first_name?: string; last_name?: string; username?: string }; sender_user_name?: string; sender_chat?: { title?: string; username?: string }; chat?: { title?: string; username?: string } };
export type TgMessage = {
  message_id: number; chat: { id: number; type?: string; title?: string }; from?: { id?: number; first_name?: string; last_name?: string; username?: string; is_bot?: boolean };
  /** Forum groups: the topic the message is in. */
  message_thread_id?: number; is_topic_message?: boolean;
  /** A post in a channel / an anonymous admin: the chat that sent it. */
  sender_chat?: { id: number; title?: string };
  /** Unix seconds (Telegram always sends it; optional here for hand-made test updates). */
  date?: number;
  /** A reply to a bot message: a reply to a notification becomes a comment (1C.4). */
  reply_to_message?: { message_id: number };
  text?: string; caption?: string; media_group_id?: string;
  forward_origin?: TgForwardOrigin; forward_date?: number; forward_from?: { first_name?: string; last_name?: string; username?: string }; forward_from_chat?: { title?: string; username?: string }; forward_sender_name?: string;
  photo?: TgFile[]; video?: TgFile; document?: TgFile; voice?: TgFile; audio?: TgFile; video_note?: TgFile;
};
export type TgCallback = {
  id: string; data?: string; message?: { chat: { id: number; type?: string }; message_id: number; /** The keyboard as it is now: the brief drops the row of a decided card and keeps the others. */ reply_markup?: { inline_keyboard: { text: string; callback_data?: string; url?: string }[][] } };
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
export type TgUpdate = {
  update_id: number; message?: TgMessage; callback_query?: TgCallback;
  /** Posts of a channel the bot is an admin of (the materials channel). */
  channel_post?: TgMessage;
  /** The bot was added to / removed from a group or channel. */
  my_chat_member?: { chat: { id: number; type?: string; title?: string }; from?: { id: number }; new_chat_member?: { status?: string } };
};

/** A file the user sent, remembered by Telegram `file_id` until it is attached somewhere. */
export type FileDesc = { fileId: string; name: string; mime: string; size: number };

/** Bots may download up to 20 MB from the cloud API (the own Bot API server takes 2 GB: `maxDownloadBytes()` in telegram.ts). */
export const MAX_BOT_DOWNLOAD = 20 * 1024 * 1024;
