import { route, json } from "@/lib/http";
import { previewFile } from "@/lib/bank/service";
import { financeSession } from "../../_lib";
import { bizOf, readMapping, readUpload } from "../_upload";

export const dynamic = "force-dynamic";

/** Wizard step 1: what is in the file (format, columns, totals). Nothing is stored. */
export const POST = route(async (req: Request) => {
  const up = await readUpload(req);
  await financeSession(true, bizOf(up.fields.business), "money.bank");
  return json(await previewFile(up.buf, up.name, readMapping(up.fields.mapping)));
});
