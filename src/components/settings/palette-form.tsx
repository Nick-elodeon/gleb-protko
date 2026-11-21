"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { t } from "@/i18n";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { InfoTip } from "@/components/ui/info-tip";
import { PALETTES, contrast, type BrandKey, type PaletteMode } from "@/lib/brand-palette";

const BIZ: BrandKey[] = ["polar", "homestory"];

/** Образец бренда для выбранной палитры: точка, чип и полоса. Цвета берутся из таблицы палитры, а не из страницы: видно до сохранения. */
function Sample({ mode }: { mode: PaletteMode }) {
  return (
    <div className="space-y-2">
      {BIZ.map((b) => {
        const c = PALETTES[mode][b];
        return (
          <div key={b} className="flex flex-wrap items-center gap-3 rounded-lg bg-surface-sunken p-3" data-sample={`${mode}-${b}`}>
            <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ background: c.brand }} />
            <span className="rounded-full px-2 py-0.5 text-micro font-semibold" style={{ background: c.soft, color: c.brand }}>{t(`media.palette.${b}`)}</span>
            <span className="relative pl-4 text-body text-ink">
              <span aria-hidden className="absolute inset-y-0.5 left-0 w-[3px] rounded-full" style={{ background: c.brand }} />
              {t("media.palette.sample")}
            </span>
            <span className="num ml-auto text-small text-muted">{t("media.palette.contrast", { value: contrast(c.brand, c.soft).toFixed(1).replace(".", ",") })}</span>
          </div>
        );
      })}
    </div>
  );
}

/** «Настройки → Бренд»: цвета брендов. «Как сейчас» по умолчанию; «Предложение» меняет только цвет бренда (HomeStory «орех»). Меняет только владелец. */
export function PaletteForm({ palette, canEdit }: { palette: PaletteMode; canEdit: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const { busy, run } = useSubmit();
  const [saved, setSaved] = useState<PaletteMode>(palette);
  const [pick, setPick] = useState<PaletteMode>(palette);
  const save = () => run(async () => {
    try {
      await api("/api/settings", { method: "POST", body: { section: "palette", palette: pick } });
      setSaved(pick); toast.ok(t("media.palette.saved")); router.refresh();
    } catch (e) { toast.error(e, t("media.palette.failed")); }
  });
  const opts: { id: PaletteMode; title: string; hint: string }[] = [
    { id: "current", title: t("media.palette.current"), hint: t("media.palette.currentHint") },
    { id: "proposal", title: t("media.palette.proposal"), hint: t("media.palette.proposalHint") },
  ];
  return (
    <section id="palette" className="card space-y-3 p-4" aria-label={t("media.palette.title")}>
      <div className="flex items-center gap-1.5">
        <h2 className="h2">{t("media.palette.title")}</h2>
        <InfoTip text={t("media.palette.tip")} label={t("media.palette.tipLabel")} />
      </div>
      <p className="text-small text-muted">{t("media.palette.lead")}</p>
      <div role="radiogroup" aria-label={t("media.palette.title")} className="grid gap-3 sm:grid-cols-2">
        {opts.map((o) => (
          <label key={o.id} className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border p-3 ${pick === o.id ? "border-ink" : "border-line"}`}>
            <input type="radio" name="palette" className="mt-1 h-5 w-5" checked={pick === o.id} disabled={!canEdit || busy} onChange={() => setPick(o.id)} />
            <span className="min-w-0 flex-1 space-y-2">
              <span className="block text-body font-medium">{o.title}</span>
              <span className="block text-small text-muted">{o.hint}</span>
              <Sample mode={o.id} />
            </span>
          </label>
        ))}
      </div>
      {canEdit ? (
        <button type="button" className="btn-primary" disabled={busy || pick === saved} onClick={save}>{t("common.common.sohranit")}</button>
      ) : <p className="text-small text-muted">{t("media.palette.onlyOwner")}</p>}
    </section>
  );
}
