"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/i18n";
import { chooseBusinessAction } from "./actions";

/** «Для какого бизнеса делаем?»: an idea without a business asks once, saves the answer on the idea and goes on to the normal «Реализовать» screen. */
export function ChooseBusiness({ ideaId, title, choices }: { ideaId: string; title: string; choices: { id: string; name: string }[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const pick = async (id: string) => {
    setBusy(id); setError("");
    const r = await chooseBusinessAction(ideaId, id);
    if (r.ok) router.refresh(); else { setError(r.error); setBusy(null); }
  };
  return (
    <div className="mx-auto max-w-md space-y-3 rounded-xl border p-5" data-testid="choose-business">
      <h1 className="text-lg font-semibold">{t("content.realise.dlyaKakogoBiznesaDelaem")}</h1>
      <p className="text-sm text-muted-foreground">{title}</p>
      <div className="flex flex-wrap gap-2">
        {choices.map((c) => (
          <button key={c.id} type="button" disabled={busy !== null} onClick={() => pick(c.id)} className="rounded-lg border px-4 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50">{c.name}</button>
        ))}
      </div>
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
