/** Telegram update shapes used by the bot (moved out of bot.ts so that the pult modules can share them). */
export type TgFile = { file_id: string; file_size?: number; mime_type?: string; file_name?: string };
export type TgMessage = {
  message_id: number; chat: { id: number }; from?: { first_name?: string };
  /** Unix seconds (Telegram always sends it; optional here for hand-made test updates). */
  date?: number;
  /** A reply to a bot message: a reply to a notification becomes a comment (1C.4). */
  reply_to_message?: { message_id: number };
  text?: string; caption?: string; media_group_id?: string;
  photo?: TgFile[]; video?: TgFile; document?: TgFile; voice?: TgFile; audio?: TgFile; video_note?: TgFile;
};
export type TgCallback = { id: string; data?: string; message?: { chat: { id: number }; message_id: number } };
export type TgUpdate = { update_id: number; message?: TgMessage; callback_query?: TgCallback };

/** A file the user sent, remembered by Telegram `file_id` until it is attached somewhere. */
export type FileDesc = { fileId: string; name: string; mime: string; size: number };

/** Bots may download up to 20 MB from Telegram. */
export const MAX_BOT_DOWNLOAD = 20 * 1024 * 1024;
