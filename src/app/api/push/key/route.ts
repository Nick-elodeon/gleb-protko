import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { vapid } from "@/lib/push/vapid";
import { subscriptionCount } from "@/lib/push/deliver";

/** The public VAPID key for `pushManager.subscribe` and whether this person already has a phone subscribed. */
export const GET = route(async () => {
  const s = await requireSession("viewer");
  return json({ publicKey: (await vapid()).publicB64, subscribed: (await subscriptionCount(s.userId)) > 0 });
});
