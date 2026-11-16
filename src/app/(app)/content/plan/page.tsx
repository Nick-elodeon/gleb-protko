import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import { ideaView, listIdeas } from "@/lib/content/d/ideas";
import { aiReady } from "@/lib/ai";
import { ymd } from "@/lib/time";
import { PlanBoard } from "./plan-board";

export const dynamic = "force-dynamic";

export default async function PlanPage() {
  const s = await requireSession("viewer");
  if (!(await loadFeatureFlags())["content.plan"]) notFound();
  const ideas = (await listIdeas(s, { limit: 400 })).map(ideaView);
  return (
    <PlanBoard
      initialIdeas={ideas} businesses={s.businesses} today={ymd(new Date())} aiReady={await aiReady()}
      canWrite={s.businesses.some((b) => can(s, "content.write", { business: b }))} canApprove={s.role === "owner" || s.flags.approve}
    />
  );
}
