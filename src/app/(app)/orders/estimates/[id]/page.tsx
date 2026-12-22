import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { calcContext, contextFor, estimateFor, pricesChanged, stripCostRules, canReadEstimates, canSeeCost, canWriteEstimates, canEditRules } from "@/lib/estimates/service";
import { EstimateEditor } from "@/components/estimates/editor";
import { learnedInfo } from "@/lib/estimates/learn";
import { oldRuleRows } from "@/lib/estimates/why-rules";
import { getSetting } from "@/lib/settings";
import { SHEET_COMPANY } from "@/lib/estimates/pdf";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function EstimatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await getSession();
  if (!canReadEstimates(s) || !UUID.test(id)) notFound();
  const [row] = await db().select().from(schema.estimates).where(eq(schema.estimates.id, id));
  if (!row) notFound();
  // Purchase prices never reach the browser of a role without the cost right (document, its frozen rules, catalog).
  const e = estimateFor(s!, row);
  const [{ rules, catalog }, order, learned] = await Promise.all([
    contextFor(row),
    e.orderId ? db().select({ number: schema.orders.number }).from(schema.orders).where(eq(schema.orders.id, e.orderId)).then((r) => r[0] ?? null) : null,
    learnedInfo(row.id).catch(() => ({ rules: [], hasText: false })),
  ]);
  // rows whose system value the rules in force now would compute differently (the card says «по правилам на момент создания сметы»)
  const oldRules = row.rulesSnap ? await calcContext().then((c) => oldRuleRows(row.doc, rules, c.rules, c.catalog)).catch(() => []) : [];
  // «Прайс изменился — обновить?»: only for an estimate still being worked on, by people who can write
  const priceNote = canWriteEstimates(s) && (row.status === "draft" || row.status === "ready") ? await pricesChanged(row).catch(() => false) : false;
  const cost = canSeeCost(s);
  const co = await getSetting("homestory.company");
  const c = co.name ? co : SHEET_COMPANY;
  const requisites = [c.name, c.regNo && `Reģ. ${c.regNo}`, c.vatNo && `PVN ${c.vatNo}`].filter(Boolean).join(" · ");
  // The browser needs sale prices for the calculator; purchase prices only for those who see the cost section. Roman matrices stay on the server.
  const cat = catalog.filter((c) => c.kind !== "roman_mech").map((c) => ({ ...c, cost: cost ? c.cost : null, data: { discount: c.data.discount, aliases: c.data.aliases, blockKind: c.data.blockKind, rollSellCents: c.data.rollSellCents, cutSellCents: c.data.cutSellCents } }));
  // The editor draws its own head («← Сметы», number, status, client card); the right edge is kept for its round buttons.
  return (
    <div className="mx-auto w-full max-w-[1320px]">
      <EstimateEditor key={e.id}
        initial={{ id: e.id, number: e.number, status: e.status, rev: e.rev, orderId: e.orderId, orderNumber: order?.number ?? null, quoteId: e.quoteId, contactId: e.contactId, doc: e.doc, updatedAt: e.updatedAt.toISOString(), sourceText: e.sourceText }}
        rules={cost ? rules : stripCostRules(rules)} catalog={cat} canWrite={canWriteEstimates(s)} canCost={cost} canRules={canEditRules(s)} requisites={requisites} learned={learned} oldRules={oldRules} pricesChanged={priceNote} />
    </div>
  );
}
