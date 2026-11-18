/** Negative keywords that block an active keyword (C.1 п.7): deterministic, no AI. Pure + one loader. */
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { negativeBlocks } from "./normalize";

export type NegItem = { id: string; level: "ad_group" | "campaign" | "shared_set"; targetExternalId: string; attachedCampaigns: string[]; text: string; matchType: string; status: string; setName: string | null };
export type KwItem = { externalId: string; text: string; matchType: string | null; campaignId: string; adGroupId: string | null; status: string | null };
export type Conflict = { negative: NegItem; keyword: KwItem };

const mt = (m: string | null | undefined): "phrase" | "exact" | "broad" => { const x = (m ?? "").toLowerCase(); return x.includes("exact") ? "exact" : x.includes("broad") ? "broad" : "phrase"; };

/** Which keywords does this negative reach? ad group → its group; campaign → its campaign; shared set → the campaigns it is attached to. */
export function reaches(n: NegItem, k: KwItem): boolean {
  if (n.level === "ad_group") return k.adGroupId === n.targetExternalId;
  if (n.level === "campaign") return k.campaignId === n.targetExternalId;
  return n.attachedCampaigns.includes(k.campaignId);
}

export function findConflicts(negatives: NegItem[], keywords: KwItem[]): Conflict[] {
  const out: Conflict[] = [];
  const active = keywords.filter((k) => k.status === "ENABLED" && k.text);
  for (const n of negatives) {
    if (n.status === "rejected") continue;
    for (const k of active) {
      // a negative never blocks a keyword by an «exact» keyword match type the way it blocks a phrase; the words decide
      if (reaches(n, k) && negativeBlocks(n.text, k.text, mt(n.matchType))) out.push({ negative: n, keyword: k });
    }
  }
  return out;
}

export async function loadConflicts(business: Business): Promise<Conflict[]> {
  const N = schema.adsNegatives, O = schema.adsObjects;
  const negs = await db().select().from(N).where(and(or(eq(N.business, business), eq(N.level, "shared_set")), eq(N.platform, "google"), inArray(N.status, ["applied", "proposed", "approved"])));
  // shared sets carry no business of their own: they come with the campaigns they are attached to
  const keywords = await db().select({ externalId: O.externalId, text: O.keywordText, matchType: O.matchType, campaignId: O.campaignExternalId, adGroupId: O.parentExternalId, status: O.status })
    .from(O).where(and(eq(O.platform, "google"), eq(O.level, "keyword"), eq(O.business, business), isNull(O.removedAt)));
  return findConflicts(
    negs.map((n) => ({ id: n.id, level: n.level, targetExternalId: n.targetExternalId, attachedCampaigns: n.attachedCampaigns, text: n.text, matchType: n.matchType, status: n.status, setName: n.setName })),
    keywords.map((k) => ({ externalId: k.externalId, text: k.text ?? "", matchType: k.matchType, campaignId: k.campaignId ?? "", adGroupId: k.adGroupId, status: k.status })),
  );
}
