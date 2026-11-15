/**
 * Who sees and who works with feedback (SPEC §9.1): everyone reads the ratings of their own business(es) — a master or an
 * administrator included, there is no money on a rating; changes are for the owner, managers and the SMM (`entity.write`
 * on type `feedback`); a viewer reads only.
 */
import type { Session } from "../auth";
import { can } from "../auth/can";
import type { Business } from "../db/schema";

export const canReadFeedback = (s: Session, business?: Business | null) => !business || s.businesses.includes(business);
export const canWriteFeedback = (s: Session, business?: Business | null) => can(s, "entity.write", { type: "feedback", business: business ?? null });
/** Businesses whose feedback the session sees (a single-business user: one). */
export const feedbackBusinesses = (s: Session): Business[] => s.businesses;
