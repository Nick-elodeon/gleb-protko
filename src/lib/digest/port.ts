/** Порт сводки для Telegram-пульта (2D, `src/lib/tgpult/ports.ts`): включается интегратором через `setDigestPort(digestPortImpl)`. */
import type { Session } from "../auth";
import { digest } from "./index";
import { dailyBrief, briefText } from "../ai";

export const digestPortImpl = {
  async build(kind: "daily" | "evening" | "weekly", session: Session): Promise<{ lines: string[] } | null> {
    const d = await digest(kind, { session, biz: session.businesses });
    // Wave 3 (3A): with a key the text comes from the `daily_brief` agent over the facts; no key, pause, budget or an invalid
    // answer → `null` and the fact list goes out unchanged.
    const brief = await dailyBrief({ kind: d.kind, at: d.at, lines: d.lines.map(({ key, text }) => ({ key, text })), facts: d.facts }).catch(() => null);
    if (brief) return { lines: briefText(brief).split("\n").filter(Boolean) };
    return { lines: d.lines.map((l) => l.text) };
  },
};
