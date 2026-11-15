/** Порт сводки для Telegram-пульта (2D, `src/lib/tgpult/ports.ts`): включается интегратором через `setDigestPort(digestPortImpl)`. */
import type { Session } from "../auth";
import { digest } from "./index";

export const digestPortImpl = {
  async build(kind: "daily" | "evening" | "weekly", session: Session): Promise<{ lines: string[] } | null> {
    const d = await digest(kind, { session, biz: session.businesses });
    return { lines: d.lines.map((l) => l.text) };
  },
};
