import Link from "next/link";
import type { Business } from "@/lib/db/schema";
import { goalLights } from "@/lib/overview";
import { GoalTile } from "./goal-tile";

/** «Цели» на «Сегодня» владельца (SPEC §3.1): шесть светофоров, цель не задана — серый, цель задаётся по клику. */
export async function GoalsBlock({ biz, now, money, canEdit }: { biz: Business[]; now: Date; money: boolean; canEdit: boolean }) {
  const lights = await goalLights(biz, now, { money });
  if (!lights.length) return null;
  return (
    <section aria-label="Цели" className="card p-4">
      <h2 className="mb-2 text-sm font-semibold text-muted">Цели</h2>
      <div className="grid gap-1 sm:grid-cols-2">{lights.map((g) => <GoalTile key={g.slot.key} g={g} canEdit={canEdit} />)}</div>
      <Link href="/analytics#goals" className="mt-2 inline-flex min-h-[44px] items-center text-sm font-semibold text-primary">Все цифры ▸</Link>
    </section>
  );
}
