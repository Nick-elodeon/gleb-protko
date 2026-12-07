/** Honest state of a machine-made Reels (pure: used by the server, the plan board and the post page). */
import type { Post } from "@/lib/db/schema";

/** A Reels made by the machine from a plan idea / trend / occasion (not uploaded by a person with a finished video). */
export const isMachineReel = (p: Pick<Post, "format" | "ideaId" | "origin">) => p.format === "reel" && (Boolean(p.ideaId) || ["plan", "trend", "occasion"].includes(p.origin ?? ""));
/** The Reels is only the trimmed source footage: it still needs its montage before anyone can approve it. */
export const reelNeedsMontage = (p: Pick<Post, "format" | "videoOptions">) => p.format === "reel" && p.videoOptions?.needsMontage === true;
export const NEEDS_MONTAGE_TEXT = "Нужен монтаж: это исходное видео без нарезки речи, титров, плашек и музыки. Откройте монтаж (кнопка ниже), экспортируйте — и пост станет готовым.";

