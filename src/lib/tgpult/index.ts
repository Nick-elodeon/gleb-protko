/**
 * Telegram «пульт» (wave 2D): the bot is a second client of the same services (D-37). `bot.ts` only routes updates here.
 * Modules: digest (08:00/19:00), approvals (`appr:`/`apprg:`), quick (text/voice → task), files («К чему?»), vacation,
 * alerts (failures). Ports to 2B/2C: ports.ts.
 */
import "./wiring";
import { sessionFromUser } from "../auth";
import type { User } from "../db/schema";
import { answer } from "./io";
import { handleApprovalCallback, handleGreenCallback } from "./approvals";
import { handleDecisionsCallback } from "./digest";
import { handleFileCallback } from "./files";
import { handleTaskUndo } from "./quick";
import { handleVacationCallback } from "./vacation";
import { handleStopCallback } from "./stop";
import { handleJournalCallback } from "./journal";
import type { TgCallback } from "./types";

export * from "./types";
export { setApprovalsPort, setDigestPort, setVacationPort } from "./ports";
export { setFileDownloader } from "./io";
export { botTick, weeklyTick, sendDigest, sendCloseDay } from "./digest";
export { deliverApproval, handleApprovalNotification } from "./approvals";
export { alertFailure, handleManualTakeover } from "./alerts";
export { handleQuickText } from "./quick";
export { describeFiles, askTarget, rememberForStudio, handleSearchText } from "./files";
export { handleVacationText, isVacationText } from "./vacation";
export { handleStopCommand, menuKeyboard, stopDoneText } from "./stop";
export { handlePostButton } from "./approvals";
export { handleJournal } from "./journal";
export { handleCardReply, voiceAllowedFor, rememberCard } from "./cards";
export { canDecide, handlePinText } from "./approvals";

export const PULT_PREFIXES = ["appr", "apprg", "tq", "tf", "vac", "dg", "stop", "jr"] as const;

/**
 * Buttons of the pult. `user` is the active user linked to the chat (null → «привяжите Telegram»).
 * Returns false when the data is not a pult button.
 */
export async function handlePultCallback(q: TgCallback, chatId: string, user: User | null): Promise<boolean> {
  const [prefix, a1, a2] = (q.data ?? "").split(":");
  if (!(PULT_PREFIXES as readonly string[]).includes(prefix)) return false;
  if (!user) { await answer(q.id, "Привяжите Telegram: Настройки → Профиль → «Привязать Telegram»"); return true; }
  const session = await sessionFromUser(user);
  switch (prefix) {
    case "appr": await handleApprovalCallback(q, chatId, user, session, a1 ?? "", a2 ?? ""); break;
    case "apprg": await handleGreenCallback(q, chatId, session, a1 ?? "", a2); break;
    case "tq": if (a2 === "undo" && a1) await handleTaskUndo(q, chatId, user, session, a1); else await answer(q.id); break;
    case "tf": await handleFileCallback(q, chatId, user, session, a1 ?? "", a2); break;
    case "vac": await handleVacationCallback(q, chatId, session, a1 ?? ""); break;
    case "stop": await handleStopCallback(q, chatId, user, a1 ?? ""); break;
    case "jr": await handleJournalCallback(q, chatId, user, session, a1 ?? "", a2); break;
    case "dg": if (a1 === "dec") await handleDecisionsCallback(q, chatId, session); else await answer(q.id); break;
  }
  return true;
}
