import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { briefLanguage } from "@/lib/content/d/ideas";
import type { Business } from "@/lib/db/schema";
import { ThreadsView } from "./threads-view";

export const dynamic = "force-dynamic";

/** «Лента Threads»: неделя коротких постов для Threads по ритму из исследования. Ничего не публикуется само. */
export default async function ThreadsPage() {
  const s = await requireSession("viewer");
  const flags = await loadFeatureFlags();
  if (!flags["content.plan"]) notFound();
  const languages: Partial<Record<Business, "ru" | "lv" | "en">> = {};
  for (const b of s.businesses) languages[b] = await briefLanguage(b);
  return (
    <ThreadsView
      businesses={s.businesses} scope={await getScope()} languages={languages}
      canWrite={s.businesses.some((b) => can(s, "content.write", { business: b }))} publishEnabled={flags["content.threads_publish"] === true}
    />
  );
}
