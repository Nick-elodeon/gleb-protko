import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { aiReady } from "@/lib/ai";
import { itemCard, resolveItemId } from "@/lib/lab";
import { ExperimentPage } from "@/components/lab/experiment-page";

export const dynamic = "force-dynamic";
const TABS = ["overview", "plan", "data", "result", "activity"];

/** /lab/E-7 (or a uuid): the experiment as a page. An idea opens in the Sheet on the board. */
export default async function LabItem({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const s = await requireSession("viewer");
  let card;
  try { card = await itemCard(s, await resolveItemId((await params).id)); } catch { notFound(); }
  if (card.item.kind !== "experiment") {
    const { redirect } = await import("next/navigation");
    redirect(card.item.kind === "idea" ? `/lab?idea=${card.item.id}` : "/lab?view=knowledge");
  }
  const tab = (await searchParams).tab;
  return <ExperimentPage initial={JSON.parse(JSON.stringify({ ...card, aiAvailable: await aiReady() }))} tab={TABS.includes(tab ?? "") ? tab! : "overview"} />;
}
