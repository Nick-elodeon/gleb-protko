import type { Business } from "../db/schema";
import { getSetting } from "../settings";
import { safeHttpUrl } from "./types";

/** The Google review link of a business from its settings; null when it is not set (the page then shows no link). */
export async function googleReviewUrl(business: Business): Promise<string | null> {
  return safeHttpUrl(await getSetting(business === "homestory" ? "homestory.reviewUrl" : "polar.reviewUrl"));
}
