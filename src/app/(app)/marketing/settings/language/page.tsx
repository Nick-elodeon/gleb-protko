import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getLanguageMode } from "@/lib/marketing/language";
import { LanguageForm } from "@/components/marketing/language-form";

export const dynamic = "force-dynamic";

/** «Режим языка» рекламы (M3-14): owner only. */
export default async function LanguagePage() {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.role !== "owner") redirect("/marketing");
  const modes = await Promise.all((["polar", "homestory"] as const).map(async (b) => ({ b, mode: await getLanguageMode(b) })));
  return (
    <div className="page-wide space-y-4">
      <h1 className="h1">Режим языка рекламы</h1>
      <p className="text-sm text-muted">Пока нет ответа VVC, безопасный режим — «Консервативный»: креатив с ценой или условиями без латышской версии не уходит на согласование.</p>
      {modes.map(({ b, mode }) => <LanguageForm key={b} business={b} mode={mode} />)}
    </div>
  );
}
