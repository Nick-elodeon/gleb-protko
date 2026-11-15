import { route, json } from "@/lib/http";
import { metricOptions } from "@/lib/lab";
import { labSession } from "../_lib";

/** GET /api/lab/metrics?business= — the catalog of metrics an experiment may use (label, unit, minimum). */
export const GET = route(async (req: Request) => {
  await labSession();
  const b = new URL(req.url).searchParams.get("business");
  return json({ metrics: metricOptions(b === "polar" || b === "homestory" ? b : null) });
});
