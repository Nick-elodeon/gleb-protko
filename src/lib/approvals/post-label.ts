/**
 * Round 3 (14.12): a post card of «Ждут меня» and «Сегодня» in the glossary words — «Одобрить «…»», «Карусель · LV · IG + FB».
 * Cards stored before round 2 still carried «Опубликовать «…» в Instagram» / «Пост (carousel, по-латышски)»: the view rebuilds the
 * title and the line from the live post every time (approvals/views.ts), so an old card reads like a new one. Pure.
 */
import { t as tl } from "@/i18n";

export type PostNetwork = "instagram" | "facebook";
const NET_SHORT: Record<PostNetwork, string> = { instagram: "IG", facebook: "FB" };
const NET_FULL: Record<PostNetwork, string> = { instagram: "Instagram", facebook: "Facebook" };

const FORMAT_KEY: Record<string, string> = { post: "decisions.postCard.fmt.post", carousel: "decisions.postCard.fmt.carousel", story: "decisions.postCard.fmt.story", reel: "decisions.postCard.fmt.reel" };
export const postFormatWord = (format: string): string => (FORMAT_KEY[format] ? tl(FORMAT_KEY[format]!) : format);
export const postCardTitle = (name: string): string => tl("decisions.postCard.title", { name });
/** «Карусель · LV · IG + FB» (no networks → no third part). */
export function postCardLine(p: { format: string; language: string; networks: readonly PostNetwork[] }): string {
  return [postFormatWord(p.format), p.language.toUpperCase(), p.networks.map((n) => NET_SHORT[n]).join(" + ")].filter(Boolean).join(" · ");
}
/** «Instagram и Facebook» for the effect line. */
export const postNetworksText = (networks: readonly PostNetwork[]): string => networks.map((n) => NET_FULL[n]).join(" + ");
