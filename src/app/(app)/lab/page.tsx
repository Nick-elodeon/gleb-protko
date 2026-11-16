import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { hasUnmigrated, loadBoard, loadLearnings, migrateHypotheses } from "@/lib/lab";
import { LabBoard } from "@/components/lab/board";

export const dynamic = "force-dynamic";

/** /lab — «Цикл» (the board of five columns) and «Знания». An idea opens in a Sheet (`?idea=`). */
export default async function Lab({ searchParams }: { searchParams: Promise<{ view?: string; q?: string; business?: string }> }) {
  const s = await requireSession("viewer");
  const sp = await searchParams;
  if (await hasUnmigrated()) await migrateHypotheses(); // the old board's cards become lab cards, once
  const view = sp.view === "knowledge" ? "knowledge" : "cycle";
  const business = sp.business === "polar" || sp.business === "homestory" ? sp.business : "";
  const board = await loadBoard(s, { business });
  const learnings = view === "knowledge" ? await loadLearnings(s, sp.q ?? "") : [];
  return <div className="mx-auto max-w-[1400px]"><p className="mb-2 text-sm"><Link href="/lab/content-ab" className="font-semibold text-primary">A/B идей контента</Link></p><LabBoard board={JSON.parse(JSON.stringify(board))} learnings={learnings} view={view} q={sp.q ?? ""} business={business} canWrite={can(s, "entity.write", { type: "lab_item", business: null })} /></div>;
}
