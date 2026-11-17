import { route, json } from "@/lib/http";
import { importStatement } from "@/lib/bank/service";
import { financeSession } from "../../_lib";
import { bizOf, readMapping, readUpload } from "../_upload";

export const dynamic = "force-dynamic";

/** Import: stores the statement and its raw lines; a repeated period adds nothing. Needs `finance.write`. */
export const POST = route(async (req: Request) => {
  const up = await readUpload(req);
  const business = bizOf(up.fields.business);
  const s = await financeSession(true, business, "money.bank");
  const r = await importStatement(s, { buf: up.buf, fileName: up.name, business, mapping: readMapping(up.fields.mapping), profile: up.fields.profile || null, saveProfileAs: up.fields.saveProfileAs || null });
  return json(r, r.knownFile ? 200 : 201);
});
