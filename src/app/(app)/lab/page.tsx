import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { hasUnmigrated, loadBoard, loadLearnings, migrateHypotheses } from "@/lib/lab";
import { LabBoard } from "@/components/lab/board";
import { TrialsList } from "@/components/lab/trials-list";
import { loadTrials } from "@/lib/lab/trials";
import { ownerV2, showSpecialist } from "@/lib/ads/specialist";
import { loadFeatureFlags } from "@/lib/auth/flags";

export const dynamic = "force-dynamic";

/** /lab — «Цикл» (the board of five columns) and «Знания». An idea opens in a Sheet (`?idea=`). */
export default async function Lab({ searchParams }: { searchParams: Promise<{ view?: string; q?: string; business?: string; idea?: string }> }) {
  const s = await requireSession("viewer");
  const sp = await searchParams;
  // П7: владелец видит список «Что попробовать» (Идёт / Итог, суммы в €); доска и «Знания» — для специалиста
  const features = await loadFeatureFlags();
  if (ownerV2(s, features) && !(await showSpecialist(s, features)) && !sp.idea) return <div className="mx-auto max-w-[900px]"><TrialsList data={await loadTrials(s)} /></div>;
  if (await hasUnmigrated()) await migrateHypotheses(); // the old board's cards become lab cards, once
  const view = sp.view === "knowledge" ? "knowledge" : "cycle";
  const business = sp.business === "polar" || sp.business === "homestory" ? sp.business : "";
  const board = await loadBoard(s, { business });
  const learnings = view === "knowledge" ? await loadLearnings(s, sp.q ?? "") : [];
  return <div className="mx-auto max-w-[1400px]"><p className="mb-2 text-sm"><Link href="/lab/content-ab" className="font-semibold text-primary">A/B идей контента</Link></p><LabBoard board={JSON.parse(JSON.stringify(board))} learnings={learnings} view={view} q={sp.q ?? ""} business={business} canWrite={can(s, "entity.write", { type: "lab_item", business: null })} /></div>;
}
