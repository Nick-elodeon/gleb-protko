/**
 * Approval kinds of the lab (`lab.hypotheses`, `lab.launch`, `lab.report`, `lab.decision`): label, main button, the
 * fingerprint for «Устарел» and the effect of «Утвердить». No import of the approvals registry here (circular): the registry
 * registers these specs (requests-w3.md), and `lab/index.ts` registers them in every process that loads the lab.
 */
import { and, desc, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db, schema } from "../db";
import type { Approval } from "../db/schema";
import type { KindSpec } from "../approvals/registry";
import { itemVersion } from "./core";
import { LAB_APPROVAL } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);

async function version(id: string, extra?: "report" | "decision"): Promise<string | null> {
  if (!UUID.test(id)) return null;
  const [it] = await db().select().from(schema.labItems).where(eq(schema.labItems.id, id));
  if (!it) return null;
  let tail: unknown = null;
  if (extra) {
    const [r] = await db().select({ id: schema.labReports.id, version: schema.labReports.version }).from(schema.labReports)
      .where(and(eq(schema.labReports.itemId, id), eq(schema.labReports.kind, extra), eq(schema.labReports.status, "draft"))).orderBy(desc(schema.labReports.version)).limit(1);
    tail = r ? [r.id, r.version] : null;
  }
  return sha([itemVersion(it), tail]);
}

async function run(a: Approval, ctx: { actorId: string | null }) {
  const { moveApproved } = await import("./flow");
  await moveApproved(a, ctx.actorId);
}

export const LAB_KINDS: Record<string, KindSpec> = {
  [LAB_APPROVAL.hypotheses]: { label: "Гипотеза", primary: "Принять гипотезу", group: "Лаборатория", telegramButtons: true, version: (id) => version(id), run },
  [LAB_APPROVAL.launch]: { label: "Запуск теста", primary: "Запустить тест", group: "Лаборатория", version: (id) => version(id), run },
  [LAB_APPROVAL.report]: { label: "Итог теста", primary: "Принять итог", group: "Лаборатория", telegramButtons: true, version: (id) => version(id, "report"), run },
  [LAB_APPROVAL.decision]: { label: "Решение по тесту", primary: "Применить решение", group: "Лаборатория", version: (id) => version(id, "decision"), run },
};
