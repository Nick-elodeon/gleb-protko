import { route, json } from "@/lib/http";
import { searchTargets } from "@/lib/bank/service";
import { financeSession } from "../../_lib";

/** Manual choice of a target: open invoices (number, client) and HomeStory orders with a balance. */
export const GET = route(async (req: Request) => {
  const s = await financeSession(true, null, "money.bank");
  const q = new URL(req.url).searchParams.get("q") ?? "";
  return json({ items: await searchTargets(s, q, null) });
});
