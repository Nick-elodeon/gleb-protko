import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { contextFor, estimateFor, stripCostRules, canReadEstimates, canSeeCost, canWriteEstimates } from "@/lib/estimates/service";
import { EstimateEditor } from "@/components/estimates/editor";
import { learnedInfo } from "@/lib/estimates/learn";
import { getSetting } from "@/lib/settings";
import { SHEET_COMPANY } from "@/lib/estimates/pdf";
import { t } from "@/i18n";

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
  const cost = canSeeCost(s);
  const co = await getSetting("homestory.company");
  const c = co.name ? co : SHEET_COMPANY;
  const requisites = [c.name, c.regNo && `Reģ. ${c.regNo}`, c.vatNo && `PVN ${c.vatNo}`].filter(Boolean).join(" · ");
  // The browser needs sale prices for the calculator; purchase prices only for those who see the cost section. Roman matrices stay on the server.
  const cat = catalog.filter((c) => c.kind !== "roman_mech").map((c) => ({ ...c, cost: cost ? c.cost : null, data: { discount: c.data.discount, aliases: c.data.aliases, blockKind: c.data.blockKind } }));
  return (
    <div className="page-wide">
      <PageHeader back={{ href: "/orders/estimates", label: t("estimates.ui.title") }} title={t("estimates.ui.estimateN", { number: e.number })}
        sub={[e.doc.client.name, e.title].filter(Boolean).join(" · ") || undefined} />
      <EstimateEditor key={e.id}
        initial={{ id: e.id, number: e.number, status: e.status, rev: e.rev, orderId: e.orderId, orderNumber: order?.number ?? null, quoteId: e.quoteId, doc: e.doc, updatedAt: e.updatedAt.toISOString() }}
        rules={cost ? rules : stripCostRules(rules)} catalog={cat} canWrite={canWriteEstimates(s)} canCost={cost} requisites={requisites} learned={learned} />
    </div>
  );
}
