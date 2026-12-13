import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import type { Business } from "@/lib/db/schema";
import { UserError } from "@/lib/crm/errors";
import { updateIdea } from "./ideas";

type Idea = Awaited<ReturnType<typeof updateIdea>>;

export const IDEA_BUSINESSES: readonly Business[] = ["polar", "homestory"];

/** Businesses the person may make this idea for: those they work with and may write content in. */
export const ideaBusinessChoices = (s: Session): Business[] => IDEA_BUSINESSES.filter((b) => s.businesses.includes(b) && can(s, "content.write", { business: b }));

/** An idea with no business gets one (saved on the idea, so the plan and the calendar show it from now on). */
export async function chooseIdeaBusiness(s: Session, ideaId: string, business: string): Promise<Idea> {
  if (!(IDEA_BUSINESSES as readonly string[]).includes(business) || !ideaBusinessChoices(s).includes(business as Business)) throw new UserError("Это относится к другому бизнесу: нет доступа.", 403);
  return updateIdea(s, ideaId, { business: business as Business });
}
