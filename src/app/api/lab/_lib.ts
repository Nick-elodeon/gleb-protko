import { requireSession, type Session } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { userActor } from "@/lib/mutate";
import { assertWrite, getItem, resolveItemId } from "@/lib/lab";
import { NotFound } from "@/lib/crm/errors";

export type Ctx = { params: Promise<{ id: string }> };

/**
 * A session that may use the lab at all: the same rule as the menu and the /lab layout (`nav.lab`: owner, manager, viewer,
 * SMM). A master or an administrator does not read the board, the cards (budgets, revenue) or the catalog through the API.
 * Writers are checked per card by `assertWrite` (staff = SMM on marketing objects).
 */
export async function labSession(write = false): Promise<Session> {
  const s = await requireSession(write ? "staff" : "viewer");
  assertCan(s, "nav.lab", {}, "Лаборатория вам недоступна.");
  return s;
}

/** Session + the card by uuid, number or «E-7»; `write` checks that this person may change the card. */
export async function open(ctx: Ctx, write: boolean) {
  const s = await labSession(write);
  const id = await resolveItemId((await ctx.params).id);
  const item = await getItem(id);
  if (s.businesses.length < 2 && item.business && !s.businesses.includes(item.business)) throw new NotFound("Карточка не найдена: возможно, её уже убрали.");
  if (write) assertWrite(s, item);
  return { s, id, item, actor: userActor(s.userId) };
}
