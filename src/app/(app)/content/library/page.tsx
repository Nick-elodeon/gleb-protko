import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { LibraryView } from "./library-view";

export const dynamic = "force-dynamic";

const STATUSES = ["draft", "generating", "ready", "pending_approval", "approved", "scheduled", "publishing", "published", "rejected", "failed"];

/** `?status=` — a filter link (home «Ваша работа»: на согласовании / запланировано / опубликовано). */
export default async function LibraryPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const sp = await searchParams;
  const s = await requireSession("viewer");
  if (!(await loadFeatureFlags())["content.library"]) notFound();
  return <LibraryView initialStatus={STATUSES.includes(sp.status ?? "") ? sp.status : ""} scope={await getScope()} businesses={s.businesses} canWrite={s.businesses.some((b) => can(s, "content.write", { business: b }))} />;
}
