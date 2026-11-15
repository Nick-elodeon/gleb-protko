/**
 * Server-component side of a public page:
 *
 *   const r = await openLinkPage(params.token, "order");
 *   if (!r.ok) return <LinkGoneView />;          // rare: the middleware already answered 410 for bad tokens
 *   r.link, r.entity, r.view.views …
 *
 * Counts the view (`recordView`, `link.viewed`) unless `count: false` (e.g. a sub-page or a POST redirect target).
 */
import { headers } from "next/headers";
import type { LinkPurpose } from "../db/schema";
import { recordView, resolveLink, type ResolvedLink, type ViewResult } from "./service";

export type OpenedLink = { ok: true; link: ResolvedLink; entity: Record<string, unknown>; view: ViewResult | null; nonce: string | null } | { ok: false };

export async function openLinkPage(token: string, purpose: LinkPurpose | readonly LinkPurpose[] | null, opts: { count?: boolean } = {}): Promise<OpenedLink> {
  const r = await resolveLink(token, { purpose });
  if (!r.ok) return { ok: false };
  const h = await headers();
  // Link previews (Telegram, WhatsApp) fetch the page too: they are not the client opening it.
  const ua = h.get("user-agent") ?? "";
  // Viber / Skype / LinkedIn / VK previews and browser prefetches (`Sec-Purpose: prefetch`) are not visits either.
  const bot = /bot|crawler|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|viber|skype|linkedin|vkshare|embedly|iframely|yandex/i.test(ua)
    || /prefetch|prerender/i.test(`${h.get("sec-purpose") ?? ""} ${h.get("purpose") ?? ""} ${h.get("x-purpose") ?? ""}`);
  const view = opts.count === false || bot ? null : await recordView(r.link);
  return { ok: true, link: r.link, entity: r.entity, view, nonce: h.get("x-nonce") };
}
