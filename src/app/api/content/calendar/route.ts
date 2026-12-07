import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { requireSession, HttpError } from "@/lib/auth";
import { getScope, scopeBiz } from "@/lib/scope";
import { readCalendar } from "@/lib/content/d/calendar-read";
import { parseRangeQuery } from "@/lib/content/cal/range";

/** GET /api/content/calendar?from=&to= (ISO moments, at most 63 days) — everything the calendar draws in the range for the businesses of the scope. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const q = new URL(req.url).searchParams;
  const range = parseRangeQuery(q.get("from"), q.get("to"));
  if (!range.ok) throw new HttpError(400, "Период указан неверно.");
  const data = await readCalendar(s, scopeBiz(await getScope()), range);
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
});
