"use client";
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Sheet } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { Pill, Empty } from "@/components/ui";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney, parseMoney } from "@/lib/money";
import { QUOTE_UNITS } from "@/lib/pricing";

export type CatalogItem = { id: string; group: string; name: string; unit: string; priceCents: number; active: boolean };
type Preset = { label: string; percent: number };
type Calc = { foldFactor: number; reservePercent: number; roundStep: number };
const GROUPS = ["Ткани", "Пошив", "Карнизы и фурнитура", "Подкладка", "Химчистка", "Работа", "Доставка"];

export function CatalogManager({ items, presets: p0, calc: c0, canEdit }: { items: CatalogItem[]; presets: Preset[]; calc: Calc; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [showArchived, setShowArchived] = useState(false);
  const [edit, setEdit] = useState<(Partial<CatalogItem> & { priceStr?: string }) | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [presets, setPresets] = useState<Preset[]>(p0);
  const [calc, setCalc] = useState({ foldFactor: String(c0.foldFactor).replace(".", ","), reservePercent: String(c0.reservePercent).replace(".", ","), roundStep: String(c0.roundStep).replace(".", ",") });

  const groups = useMemo(() => {
    const m = new Map<string, CatalogItem[]>();
    for (const it of items.filter((i) => showArchived || i.active)) m.set(it.group || "Без группы", [...(m.get(it.group || "Без группы") ?? []), it]);
    return [...m.entries()];
  }, [items, showArchived]);
  const knownGroups = useMemo(() => [...new Set([...GROUPS, ...items.map((i) => i.group).filter(Boolean)])], [items]);
  const archivedCount = items.filter((i) => !i.active).length;

  const guard = async (fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try { await fn(); } catch (e) { setErr(errorMessage(e)); toast.error(e); } finally { busyRef.current = false; setBusy(false); }
  };
  const saveItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    const cents = parseMoney(edit.priceStr ?? "");
    if (!edit.name?.trim()) { setErr("Введите название позиции"); return; }
    if (cents === null || cents < 0) { setErr("Цена введена неверно: пример 18,50"); return; }
    void guard(async () => {
      setErr(null);
      const body = { group: edit.group?.trim() ?? "", name: edit.name!.trim(), unit: edit.unit?.trim() || "шт", price: cents };
      if (edit.id) await api(`/api/price-items/${edit.id}`, { method: "PATCH", body }); else await api("/api/price-items", { method: "POST", body });
      toast.ok(edit.id ? "Позиция сохранена" : "Позиция добавлена"); setEdit(null); router.refresh();
    });
  };
  const toggle = (it: CatalogItem) => guard(async () => {
    await api(`/api/price-items/${it.id}`, { method: "PATCH", body: { active: !it.active } });
    toast.ok(it.active ? "Позиция в архиве: в КП она не предлагается, старые КП не изменились" : "Позиция возвращена из архива"); router.refresh();
  });
  const savePresets = () => guard(async () => {
    await api("/api/finance/company", { method: "PUT", body: { discountPresets: presets.filter((x) => x.label.trim()).map((x) => ({ label: x.label.trim(), percent: x.percent })) } });
    toast.ok("Скидки сохранены"); router.refresh();
  });
  const saveCalc = () => guard(async () => {
    const n = (s: string) => Number(s.replace(",", "."));
    await api("/api/finance/company", { method: "PUT", body: { calc: { foldFactor: n(calc.foldFactor), reservePercent: n(calc.reservePercent), roundStep: n(calc.roundStep) } } });
    toast.ok("Параметры калькулятора сохранены"); router.refresh();
  });

  return (
    <div className="space-y-8">
      <section aria-labelledby="cat-h">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="cat-h" className="text-lg font-semibold">Позиции</h2>
          <div className="flex items-center gap-3">
            {archivedCount > 0 && <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Показать архив ({archivedCount})</label>}
            {canEdit && <button className="btn-primary" onClick={() => { setErr(null); setEdit({ group: "", name: "", unit: "шт", priceStr: "" }); }}>+ Позиция</button>}
          </div>
        </div>
        {items.length === 0 ? <Empty title="Прайса пока нет" text="Цены вносите сами: добавьте первые позиции. Каталог нужен только для подсказок в КП, строки можно вводить и вручную." action={canEdit ? <button className="btn-primary" onClick={() => setEdit({ group: "", name: "", unit: "шт", priceStr: "" })}>Добавить позицию</button> : undefined} /> : (
          <div className="space-y-4">
            {groups.map(([g, list]) => (
              <div key={g} className="card overflow-hidden">
                <h3 className="border-b border-line bg-stone/60 px-4 py-2 text-[13px] font-semibold text-muted">{g}</h3>
                <ul className="divide-y divide-line">
                  {list.map((it) => (
                    <li key={it.id} className={clsx("flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm", !it.active && "bg-stone/40 text-muted")}>
                      <span className="min-w-0 flex-1 basis-48 font-medium">{it.name}{!it.active && <span className="ml-2"><Pill tone="neutral">архив</Pill></span>}</span>
                      <span className="num">{fmtMoney(it.priceCents, { decimals: "always" })} <span className="text-muted">/ {it.unit}</span></span>
                      {canEdit && <span className="flex gap-1">
                        <button className="btn-quiet min-h-[36px] text-xs" onClick={() => { setErr(null); setEdit({ ...it, priceStr: String(it.priceCents / 100).replace(".", ",") }); }}>Изменить</button>
                        <button className="btn-quiet min-h-[36px] text-xs" disabled={busy} onClick={() => void toggle(it)}>{it.active ? "В архив" : "Вернуть"}</button>
                      </span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
        <p className="mt-2 text-xs text-muted">Позиции не удаляются: в архив их можно убрать, чтобы они не предлагались в КП. Цена копируется в КП в момент выбора, поэтому правка цены не меняет старые КП.</p>
      </section>

      <section aria-labelledby="disc-h" className="card p-4">
        <h2 id="disc-h" className="h2">Скидки для КП</h2>
        <p className="mb-3 text-xs text-muted">В КП выбирается одна скидка: скидки не суммируются. Названия и проценты — заготовки для выбора.</p>
        <div className="space-y-2">
          {presets.map((x, i) => (
            <div key={i} className="grid grid-cols-[1fr_90px_36px] gap-2">
              <input aria-label="Название скидки" className="input" disabled={!canEdit} value={x.label} maxLength={60} onChange={(e) => setPresets(presets.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} />
              <input aria-label="Процент" className="input num" inputMode="decimal" disabled={!canEdit} value={String(x.percent).replace(".", ",")} onChange={(e) => setPresets(presets.map((y, j) => (j === i ? { ...y, percent: Math.min(100, Number(e.target.value.replace(",", ".")) || 0) } : y)))} />
              <button className="btn-quiet px-1 text-lg" aria-label="Убрать скидку" disabled={!canEdit} onClick={() => setPresets(presets.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
        </div>
        {canEdit && <div className="mt-3 flex gap-2"><button className="btn-ghost" onClick={() => setPresets([...presets, { label: "", percent: 5 }])}>+ Скидка</button><button className="btn-primary" disabled={busy} onClick={() => void savePresets()}>Сохранить скидки</button></div>}
      </section>

      <section aria-labelledby="calc-h" className="card p-4">
        <h2 id="calc-h" className="h2">Подсказка метража ткани</h2>
        <p className="mb-3 text-xs text-muted">Метраж = ширина карниза × складка × (1 + запас), округление вверх до шага. Это подсказка в КП: строку всегда можно поправить руками.</p>
        <div className="grid grid-cols-3 gap-3">
          <label><span className="label">Складка ×</span><input className="input num" inputMode="decimal" disabled={!canEdit} value={calc.foldFactor} onChange={(e) => setCalc({ ...calc, foldFactor: e.target.value })} /></label>
          <label><span className="label">Запас, %</span><input className="input num" inputMode="decimal" disabled={!canEdit} value={calc.reservePercent} onChange={(e) => setCalc({ ...calc, reservePercent: e.target.value })} /></label>
          <label><span className="label">Шаг, м</span><input className="input num" inputMode="decimal" disabled={!canEdit} value={calc.roundStep} onChange={(e) => setCalc({ ...calc, roundStep: e.target.value })} /></label>
        </div>
        {canEdit && <button className="btn-primary mt-3" disabled={busy} onClick={() => void saveCalc()}>Сохранить</button>}
      </section>

      <Sheet open={!!edit} onClose={() => !busy && setEdit(null)} title={edit?.id ? "Изменить позицию" : "Новая позиция"}
        footer={<><button type="button" className="btn-quiet" onClick={() => setEdit(null)} disabled={busy}>Отмена</button><button form="cat-form" className="btn-primary" disabled={busy}>{busy ? "Сохраняю…" : "Сохранить"}</button></>}>
        {edit && (
          <form id="cat-form" onSubmit={saveItem} className="space-y-3 pt-1">
            <label className="block"><span className="label">Название</span><input className="input" data-autofocus maxLength={120} value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Например: Пошив шторы, складка 2.0" /></label>
            <label className="block"><span className="label">Группа</span><input className="input" list="cat-groups" maxLength={60} value={edit.group ?? ""} onChange={(e) => setEdit({ ...edit, group: e.target.value })} /><datalist id="cat-groups">{knownGroups.map((g) => <option key={g} value={g} />)}</datalist></label>
            <div className="grid grid-cols-2 gap-3">
              <label><span className="label">Единица</span><input className="input" list="cat-units" maxLength={20} value={edit.unit ?? ""} onChange={(e) => setEdit({ ...edit, unit: e.target.value })} /><datalist id="cat-units">{QUOTE_UNITS.map((u) => <option key={u} value={u} />)}</datalist></label>
              <label><span className="label">Цена, €</span><input className="input num" inputMode="decimal" value={edit.priceStr ?? ""} onChange={(e) => setEdit({ ...edit, priceStr: e.target.value })} placeholder="18,50" /></label>
            </div>
            {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
          </form>
        )}
      </Sheet>
    </div>
  );
}
