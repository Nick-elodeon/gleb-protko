/**
 * The system sends the invitation (0058): by e-mail from the business box, or by WhatsApp from the business number.
 * WhatsApp to a new number is outside the 24-hour window, so it needs an approved template: `sendWhatsAppTemplate(business, to, templateName, vars)`
 * (exported from `crm/channels`, «Каналы» number + approved template). When the number is not connected or the template is not approved, the owner gets
 * a `wa.me` link with the text filled in («Открыть WhatsApp») and the copy-link button stays as before.
 * Nothing here is sent without the owner pressing «Отправить приглашение» / «Отправить снова».
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, TeamInvite } from "../db/schema";
import { mutate, userActor, withTx } from "../mutate";
import { NotFound, UserError } from "../crm/errors";
import { t } from "@/i18n";
import { withLocale } from "@/i18n/server";
import { hashToken, INVITE_TTL_MS, inviteUrl } from "./invites";
import { randomBytes } from "node:crypto";
import { normalizeLocale, type Locale } from "@/i18n/core";

export const INVITE_TEMPLATE = "team_invite";

export type SendOutcome =
  | { status: "sent"; channel: "email" | "whatsapp" }
  | { status: "fallback"; channel: "email" | "whatsapp"; reason: string; waLink?: string }
  | { status: "link_only" };

const BRAND: Record<Business, string> = { homestory: "HomeStory", polar: "Polar Recovery Club" };

/** The business that writes: the only one of the invitation, else HomeStory. */
export const senderBusiness = (b: Business[]): Business => (b.length === 1 ? b[0] : "homestory");

export const cleanPhone = (v: string): string | null => {
  const d = v.replace(/[^\d]/g, "");
  return d.length >= 8 && d.length <= 15 ? d : null;
};
export const cleanEmail = (v: string): string | null => {
  const e = v.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
};

export function inviteTexts(p: { locale: Locale; name: string; business: Business; url: string; hours?: number }) {
  const hours = p.hours ?? INVITE_TTL_MS / 3600_000;
  const vars = { name: p.name || "", brand: BRAND[p.business], url: p.url, hours };
  const l = p.locale;
  return withLocale(l, () => ({ subject: t("team.send.subject", vars), body: p.name ? t("team.send.body", vars) : t("team.send.bodyNoName", vars) }));
}

type TemplateFn = (business: Business, to: string, templateName: string, vars: string[], opts?: { language?: string }) => Promise<unknown>;
async function templateSender(): Promise<TemplateFn | null> {
  const mod = (await import("../crm/channels")) as unknown as { sendWhatsAppTemplate?: TemplateFn };
  return typeof mod.sendWhatsAppTemplate === "function" ? mod.sendWhatsAppTemplate : null;
}

/** Send one invitation by its channel. Never throws for delivery problems: they become a fallback the owner sees. */
export async function deliverInvite(inv: Pick<TeamInvite, "channel" | "contact" | "nameHint" | "businesses" | "locale">, url: string): Promise<SendOutcome> {
  const business = senderBusiness(inv.businesses);
  const locale = normalizeLocale(inv.locale);
  const txt = inviteTexts({ locale, name: inv.nameHint, business, url });
  if (inv.channel === "email") {
    const to = cleanEmail(inv.contact);
    if (!to) return { status: "fallback", channel: "email", reason: t("team.send.badEmail") };
    const { sendPlainMail, MailSendError } = await import("../mail/outbound");
    // the box of the business first, then the other one
    const order: Business[] = [business, ...(["homestory", "polar"] as Business[]).filter((b) => b !== business)];
    try {
      for (const b of order) {
        const id = await sendPlainMail(b, to, txt.subject, txt.body);
        if (id !== null) return { status: "sent", channel: "email" };
      }
      return { status: "fallback", channel: "email", reason: t("team.send.noMailbox") };
    } catch (e) {
      if (e instanceof MailSendError) return { status: "fallback", channel: "email", reason: e.message };
      throw e;
    }
  }
  if (inv.channel === "whatsapp") {
    const to = cleanPhone(inv.contact);
    if (!to) return { status: "fallback", channel: "whatsapp", reason: t("team.send.badPhone") };
    const waLink = `https://wa.me/${to}?text=${encodeURIComponent(txt.body)}`;
    const send = await templateSender();
    if (!send) return { status: "fallback", channel: "whatsapp", reason: t("team.send.noTemplate"), waLink };
    try {
      await send(business, to, INVITE_TEMPLATE, [inv.nameHint || withLocale(locale, () => t("team.send.waNameFallback")), url, String(INVITE_TTL_MS / 3600_000)], { language: locale });
      return { status: "sent", channel: "whatsapp" };
    } catch (e) {
      return { status: "fallback", channel: "whatsapp", reason: (e as Error).message || t("team.send.waFailed"), waLink };
    }
  }
  return { status: "link_only" };
}

/** Save the result of a send on the invitation (journal column «отправлено»). */
export async function recordSend(id: string, o: SendOutcome, now = new Date()): Promise<void> {
  const i = schema.teamInvites;
  if (o.status === "sent") {
    await db().update(i).set({ sentAt: now, sendError: null, sendCount: sql`${i.sendCount} + 1` }).where(eq(i.id, id));
  } else if (o.status === "fallback") {
    await db().update(i).set({ sendError: o.reason }).where(eq(i.id, id));
  }
}

/**
 * «Отправить снова»: the link of an invitation is shown once and only its hash is stored, so a re-send makes a fresh link for the same
 * invitation (the old one stops working), starts the 72 hours again and sends it by the chosen channel (or the saved one).
 */
export async function resendInvite(id: string, actorId: string, p: { channel?: "link" | "email" | "whatsapp"; contact?: string } = {}, now = new Date()): Promise<{ url: string; invite: TeamInvite; outcome: SendOutcome }> {
  const token = randomBytes(32).toString("base64url");
  const invite = await withTx(async (tx) => {
    const i = schema.teamInvites;
    const [cur] = await tx.select().from(i).where(eq(i.id, id)).for("update");
    if (!cur) throw new NotFound(t("team.err.inviteNotFound"));
    if (cur.acceptedAt) throw new UserError(t("team.err.inviteAccepted"), 409);
    if (cur.revokedAt) throw new UserError(t("team.err.inviteAlreadyRevoked"), 409);
    const [row] = await tx.update(i).set({
      tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
      ...(p.channel ? { channel: p.channel } : {}), ...(p.contact !== undefined ? { contact: p.contact.trim().slice(0, 120) } : {}),
    }).where(and(eq(i.id, id), isNull(i.acceptedAt), isNull(i.revokedAt))).returning();
    await mutate(tx, { entityType: "user_invite", entityId: id, actor: userActor(actorId), changes: { resent: [null, now.toISOString()] } });
    return row;
  });
  const url = inviteUrl(token);
  const outcome = await deliverInvite(invite, url);
  await recordSend(id, outcome, now);
  return { url, invite, outcome };
}
