import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { LibraryView } from "./library-view";

export const dynamic = "force-dynamic";

export default async function LibraryPage() {
  const s = await requireSession("viewer");
  const flags = await loadFeatureFlags();
  if (!flags["content.library"]) notFound();
  return <LibraryView scope={await getScope()} businesses={s.businesses} writable={s.businesses.filter((b) => can(s, "content.write", { business: b }))} threads={flags["content.plan"] === true} video={flags["content.video"] === true} />;
}
