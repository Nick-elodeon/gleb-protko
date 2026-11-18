/**
 * Results of read-only tools for a marketing agent (M3-12, critic P1-16): campaign names, search terms and competitors' texts are
 * written by strangers, so a tool result goes back to the model wrapped as untrusted data, and a chat answer keeps internal links only.
 */
import { UNTRUSTED_READ_TOOLS, wrapUntrusted } from "@/lib/ai/untrusted";
import { stripExternalLinks } from "./render";

export function toolResultForModel(tool: string, data: unknown): string {
  if (!UNTRUSTED_READ_TOOLS.has(tool)) throw new Error(`Инструмент «${tool}» не входит в список только-чтения.`);
  return wrapUntrusted([{ source: `инструмент ${tool}`, text: JSON.stringify(data).slice(0, 20_000) }]);
}

/** What the chat may show: the answer without external links. */
export const chatAnswerSafe = (text: string) => stripExternalLinks(text);
