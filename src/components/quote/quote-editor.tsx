"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Dialog } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm";
import { DateTimeField } from "@/components/ui/date-time-field";
import { rigaLocalToIso, toRigaLocalInput } from "@/components/ui/datetime";
import { waHref } from "@/components/ui/contact-link";
import { useToast } from "@/components/ui/toast";
import { Icon, Pill } from "@/components/ui";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney, lineTotal, quoteTotals, toCents } from "@/lib/money";
import { fabricMeters, QUOTE_UNITS, type CalcSettings } from "@/lib/pricing";
import { MoneyInput } from "@/components/orders/money-input";
import { useDraft, useOnline } from "@/components/orders/use-draft";

type Line = { title: string; qty: number; unit: string; price: number };
type Lang = "ru" | "lv" | "en";
export type QuoteView = {
  id: string; number: string; version: number; status: string; token: string; revokedAt: string | null; sentAt: string | null;
  lines: Line[]; discountPercent: number; discountLabel: string; prepayPercent: number; terms: string; language: Lang; validUntil: string | null;
};
export type Catalog = { id: string; name: string; unit: string; price: number; group: string }[];
type Payload = Omit<QuoteView, "id" | "number" | "version" | "status" | "token" | "revokedAt" | "sentAt">;

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const STATUS: Record<string, { label: string; tone: "neutral" | "info" | "ok" | "warn" | "bad" }> = {
  draft: { label: "Черновик", tone: "neutral" }, sent: { label: "Отправлено", tone: "info" }, accepted: { label: "Принято", tone: "ok" }, declined: { label: "Отклонено", tone: "bad" },
};
const LANG_NAME: Record<Lang, string> = { ru: "Русский", lv: "Latviešu", en: "English" };

export function QuoteEditor({ quote, order, versions, catalog, vat, presets, calc, texts, companyMissing, companyBlocking, url, urlIsLocal, prepayDefaultPercent }: {
  quote: QuoteView;
  order: { id: string; number: number; stage: string; name: string; phone: string | null };
  versions: { id: string; number: string; status: string }[];
  catalog: Catalog; vat: { mode: "included" | "excluded" | "off"; rate: number; showLine: boolean };
  presets: { label: string; percent: number }[]; calc: CalcSettings; texts: Record<Lang, { greeting: string; terms: string }>;
  companyMissing: string[]; companyBlocking: boolean; url: string; urlIsLocal: boolean; prepayDefaultPercent: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const frozen = quote.status !== "draft";
  const draftStore = useDraft<Payload>(`quote:${quote.id}`);
  const initial: Payload = useMemo(() => ({ lines: quote.lines, discountPercent: quote.discountPercent, discountLabel: quote.discountLabel, prepayPercent: quote.prepayPercent, terms: quote.terms, language: quote.language, validUntil: quote.validUntil }), [quote]);
  const [p, setP] = useState<Payload>(initial);
  const [saved, setSaved] = useState<Payload>(initial);
  const [state, setState] = useState<"saved" | "saving" | "dirty" | "failed">("saved");
  const [failMsg, setFailMsg] = useState<string | null>(null);
  const [calcFor, setCalcFor] = useState<number | null>(null);
  const [calcW, setCalcW] = useState("");
  const [fold, setFold] = useState(calc.foldFactor);
  const [reserve, setReserve] = useState(calc.reservePercent);
  const [sendOpen, setSendOpen] = useState(false);
  const [sent, setSent] = useState<{ url: string } | null>(null);
  const [acceptedInfo, setAcceptedInfo] = useState<{ total: number; prepay: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const pRef = useRef(p); pRef.current = p;
  const dirty = JSON.stringify(p) !== JSON.stringify(saved);

  useEffect(() => { // черновик из браузера (обрыв сети/перезагрузка)
    if (frozen) { draftStore.clear(); return; }
    const d = draftStore.load();
    if (d && JSON.stringify(d) !== JSON.stringify(initial)) { setP(d); setState("dirty"); toast.show({ text: "Восстановлен несохранённый ввод КП", tone: "info" }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pending = useRef(false);
  const save = useCallback(async (): Promise<boolean> => {
    if (busyRef.current) { pending.current = true; return false; } // правка во время сохранения: повторим сразу после него
    const snapshot = pRef.current;
    busyRef.current = true; setState("saving"); setFailMsg(null);
    let ok = false;
    try {
      await api(`/api/quotes/${quote.id}`, { method: "PATCH", body: snapshot });
      setSaved(snapshot); draftStore.clear(); ok = true;
      setState(JSON.stringify(pRef.current) === JSON.stringify(snapshot) ? "saved" : "dirty");
    } catch (e) { setState("failed"); setFailMsg(errorMessage(e)); }
    finally { busyRef.current = false; }
    if (ok && (pending.current || JSON.stringify(pRef.current) !== JSON.stringify(snapshot))) { pending.current = false; return save(); }
    return ok;
  }, [quote.id, draftStore]);

  // автосохранение: через секунду после последней правки
  useEffect(() => {
    if (frozen || !dirty) return;
    draftStore.save(p);
    if (state === "saved") setState("dirty");
    const t = setTimeout(() => { void save(); }, 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p, frozen]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const totals = useMemo(() => quoteTotals({ lines: p.lines.map((l) => ({ qty: l.qty, price: toCents(l.price) })), discountPercent: p.discountPercent, prepayPercent: p.prepayPercent, vat: { mode: vat.mode, rate: vat.rate } }), [p, vat]);
  const set = <K extends keyof Payload>(k: K, v: Payload[K]) => setP((x) => ({ ...x, [k]: v }));
  const updLine = (i: number, patch: Partial<Line>) => set("lines", p.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const pickCatalog = (i: number, name: string) => {
    const hit = catalog.find((c) => c.name === name);
    if (hit) updLine(i, { title: hit.name, unit: hit.unit, price: hit.price }); // цена копируется снапшотом
    else updLine(i, { title: name });
  };
  const changeLang = (lang: Lang) => setP((x) => ({ ...x, language: lang, terms: !x.terms.trim() || x.terms === texts[x.language].terms ? texts[lang].terms : x.terms }));
  const langMismatch = (() => {
    const cyr = p.lines.filter((l) => /[а-яё]/i.test(l.title)).length;
    const lat = p.lines.filter((l) => l.title.trim() && !/[а-яё]/i.test(l.title)).length;
    if (p.language !== "ru" && cyr > 0) return `Названия позиций на русском (${cyr} из ${p.lines.length}), а КП на языке «${LANG_NAME[p.language]}»: клиент увидит два языка сразу.`;
    if (p.language === "ru" && lat > 0 && cyr === 0) return "Названия позиций не на русском, а КП на русском: проверьте язык.";
    return null;
  })();
  const preset = presets.find((x) => x.percent === p.discountPercent && x.label === p.discountLabel);

  const [revokeOpen, setRevokeOpen] = useState(false);
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [sendAnyway, setSendAnyway] = useState(false);
  const act = async (action: string) => {
    if (busyRef.current) return null;
    busyRef.current = true; setBusy(true);
    try { return await api<Record<string, unknown>>(`/api/quotes/${quote.id}`, { method: "POST", body: { action } }); }
    catch (e) { toast.error(e); return null; }
    finally { busyRef.current = false; setBusy(false); }
  };
  const openSend = async () => {
    if (dirty && !(await save())) { toast.show({ text: "Сначала нужно сохранить правки: КП не сохранилось, повторите.", tone: "bad" }); return; }
    setSent(null); setSendAnyway(false); setSendOpen(true);
  };
  const doSend = async () => {
    const r = await act("send");
    if (!r) return;
    const pa = r.pendingApproval as { message?: string } | undefined;
    if (pa) { setSendOpen(false); toast.show({ text: pa.message ?? "КП отправлено на утверждение: после решения оно уйдёт клиенту.", tone: "info" }); router.refresh(); return; }
    setSent({ url: String(r.url) }); router.refresh();
  };
  const copy = async (text: string, what = "Ссылка скопирована") => {
    try { await navigator.clipboard.writeText(text); toast.ok(what); } catch { toast.show({ text: "Браузер не дал доступ к буферу: выделите ссылку и скопируйте вручную.", tone: "bad" }); }
  };
  const msgText = (u: string) => `${texts[p.language].greeting.replace(/\{имя\}/g, order.name.split(/\s+/)[0])}\n${u}`;
  const doAccept = async () => {
    const r = await act("accept");
    if (r) { setAcceptedInfo({ total: Number(r.orderTotalCents), prepay: Number(r.prepayCents) }); router.refresh(); }
  };
  const moveStage = async (stage: string, label: string) => {
    try { await api(`/api/orders/${order.id}`, { method: "PATCH", body: { stage } }); toast.ok(`Этап заказа: «${label}»`); router.refresh(); }
    catch (e) { toast.error(e); }
  };

  const st = STATUS[quote.status] ?? STATUS.draft;
  return (
    <div className="pb-40 lg:pb-0">
      {companyMissing.length > 0 && !frozen && (
        <p className="mb-4 flex gap-2 rounded-xl border border-warn/30 bg-warn/[0.06] px-4 py-3 text-sm"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
          <span>В реквизитах не заполнено: {companyMissing.join(", ")}. КП откроется без этих данных. <Link href="/settings/company" className="font-semibold text-primary hover:underline">Заполнить реквизиты</Link></span></p>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Pill tone={st.tone}>{st.label}</Pill>
        {quote.revokedAt && <Pill tone="bad">Ссылка отозвана</Pill>}
        {versions.length > 1 && (
          <span className="flex flex-wrap items-center gap-1 text-sm text-muted">Версии:
            {versions.map((v) => <Link key={v.id} href={`/orders/${order.id}/quote?v=${v.id}`} className={clsx("rounded-md px-1.5 py-0.5 hover:bg-stone-2", v.id === quote.id ? "bg-stone-2 font-semibold text-ink" : "text-primary")}>{v.number}</Link>)}
          </span>
        )}
        <span className="text-sm text-muted" aria-live="polite">
          {frozen ? "Отправлено: правки только через новую версию" : state === "saving" ? "Сохраняю…" : state === "saved" ? "Сохранено" : state === "failed" ? "Не сохранено" : "Есть несохранённые правки"}
        </span>
      </div>
      {(state === "failed" || (!online && dirty)) && !frozen && (
        <div role="alert" className="mb-4 rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm text-bad">Не сохранено: {failMsg ?? "нет сети"}. Введённое осталось в этом браузере. <button className="font-semibold underline" onClick={() => void save()}>Повторить</button></div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-6">
          <section className="card p-4" aria-labelledby="q-lines">
            <div className="mb-3 flex items-center justify-between"><h2 id="q-lines" className="h2">Позиции</h2><span className="text-xs text-muted">Цена из каталога копируется в строку и дальше не меняется сама</span></div>
            <datalist id="q-catalog">{catalog.map((c) => <option key={c.id} value={c.name}>{c.group ? `${c.group}, ` : ""}{eur(toCents(c.price))} / {c.unit}</option>)}</datalist>
            <datalist id="q-units">{QUOTE_UNITS.map((u) => <option key={u} value={u} />)}</datalist>
            {p.lines.length === 0 && <p className="mb-3 rounded-lg bg-stone px-3 py-3 text-sm text-muted">В КП пока нет позиций. Добавьте первую строку: название, количество и цену. {catalog.length === 0 && <>Каталог пуст, вводите вручную или <Link className="font-semibold text-primary" href="/settings/catalog">заполните каталог</Link>.</>}</p>}
            <ol className="space-y-3">
              {p.lines.map((l, i) => (
                <li key={i} className="rounded-xl border border-line bg-stone/50 p-3">
                  <div className="flex items-start gap-2">
                    <label className="min-w-0 flex-1"><span className="sr-only">Название позиции {i + 1}</span>
                      <input className="input" list="q-catalog" disabled={frozen} placeholder="Название (начните вводить, чтобы выбрать из каталога)" maxLength={200} value={l.title} onChange={(e) => pickCatalog(i, e.target.value)} /></label>
                    <button type="button" disabled={frozen} aria-label={`Удалить позицию ${i + 1}`} className="btn-quiet min-h-[40px] px-2 text-lg leading-none" onClick={() => set("lines", p.lines.filter((_, j) => j !== i))}>×</button>
                  </div>
                  <div className="mt-2 grid grid-cols-[1fr_1fr] gap-2 sm:grid-cols-[90px_110px_1fr_auto]">
                    <label><span className="label">Кол-во</span><MoneyInput value={l.qty || undefined} disabled={frozen} onValue={(v) => updLine(i, { qty: v ?? 0 })} placeholder="1" /></label>
                    <label><span className="label">Ед.</span><input className="input" list="q-units" disabled={frozen} maxLength={20} value={l.unit} onChange={(e) => updLine(i, { unit: e.target.value })} /></label>
                    <label><span className="label">Цена, €</span><MoneyInput value={l.price} disabled={frozen} onValue={(v) => updLine(i, { price: v ?? 0 })} placeholder="0" /></label>
                    <div className="flex flex-col justify-end"><span className="label">Сумма</span><div className="num flex h-[38px] items-center font-semibold">{eur(lineTotal(l.qty, toCents(l.price)))}</div></div>
                  </div>
                  {!frozen && (
                    <div className="mt-2">
                      <button type="button" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary hover:underline" onClick={() => { setCalcFor(calcFor === i ? null : i); setCalcW(""); }}>{calcFor === i ? "Скрыть метраж" : "Рассчитать метраж ткани"}</button>
                      {calcFor === i && (
                        <div className="mt-2 grid grid-cols-3 items-end gap-2 rounded-lg bg-white p-2 text-sm">
                          <label><span className="label">Ширина карниза, см</span><input className="input num" inputMode="decimal" value={calcW} onChange={(e) => setCalcW(e.target.value)} /></label>
                          <label><span className="label">Складка (во сколько раз ткань шире карниза)</span><input className="input num" inputMode="decimal" value={String(fold).replace(".", ",")} onChange={(e) => setFold(Number(e.target.value.replace(",", ".")) || 0)} /></label>
                          <label><span className="label">Запас, %</span><input className="input num" inputMode="decimal" value={String(reserve).replace(".", ",")} onChange={(e) => setReserve(Number(e.target.value.replace(",", ".")) || 0)} /></label>
                          {(() => {
                            const m = fabricMeters(Number(calcW.replace(",", ".")), { ...calc, foldFactor: fold, reservePercent: reserve });
                            return <div className="col-span-3 flex flex-wrap items-center gap-3"><span>Нужно: <b className="num">{m ? String(m).replace(".", ",") : "—"} м</b> (округление вверх до {String(calc.roundStep).replace(".", ",")} м)</span>
                              <button type="button" className="btn-ghost" disabled={!m} onClick={() => { updLine(i, { qty: m, unit: "м" }); setCalcFor(null); }}>Подставить в строку</button></div>;
                          })()}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
            <button type="button" disabled={frozen} className="btn-ghost mt-3" onClick={() => set("lines", [...p.lines, { title: "", qty: 1, unit: "шт", price: 0 }])}>+ Добавить позицию</button>
          </section>

          <section className="card grid gap-4 p-4 sm:grid-cols-2" aria-labelledby="q-cond">
            <h2 id="q-cond" className="h2 sm:col-span-2">Скидка, предоплата, срок</h2>
            <label><span className="label">Скидка</span>
              <select className="input" disabled={frozen} value={preset ? presets.indexOf(preset) : p.discountPercent === 0 ? "none" : "custom"} onChange={(e) => {
                const v = e.target.value;
                if (v === "none") setP((x) => ({ ...x, discountPercent: 0, discountLabel: "" }));
                else if (v !== "custom") { const pr = presets[Number(v)]; setP((x) => ({ ...x, discountPercent: pr.percent, discountLabel: pr.label })); }
              }}>
                <option value="none">Без скидки</option>
                {presets.map((x, i) => <option key={i} value={i}>{x.label}, {x.percent}%</option>)}
                <option value="custom">Другая…</option>
              </select>
              <span className="mt-1 block text-xs text-muted">Одна скидка на всё КП: скидки не суммируются.</span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label><span className="label">Скидка, %</span><MoneyInput value={p.discountPercent || undefined} disabled={frozen} onValue={(v) => set("discountPercent", Math.min(100, v ?? 0))} placeholder="0" /></label>
              <label><span className="label">Название скидки (увидит клиент)</span><input className="input" disabled={frozen} maxLength={80} value={p.discountLabel} onChange={(e) => set("discountLabel", e.target.value)} /></label>
            </div>
            <label><span className="label">Предоплата, %</span><MoneyInput value={p.prepayPercent} disabled={frozen} onValue={(v) => set("prepayPercent", Math.min(100, v ?? 0))} />
              <span className="mt-1 block text-xs text-muted">По умолчанию {prepayDefaultPercent}% (настраивается в реквизитах)</span></label>
            <DateTimeField label="КП действует до" dateOnly hint={false} disabled={frozen} value={p.validUntil ? rigaLocalToIso(`${p.validUntil}T00:00`) : null}
              onChange={(iso) => set("validUntil", iso ? toRigaLocalInput(iso).slice(0, 10) : null)} />
            <label><span className="label">Язык КП</span>
              <select className="input" disabled={frozen} value={p.language} onChange={(e) => changeLang(e.target.value as Lang)}>{(Object.keys(LANG_NAME) as Lang[]).map((k) => <option key={k} value={k}>{LANG_NAME[k]}</option>)}</select>
              <span className="mt-1 block text-xs text-muted">Условия обновятся на выбранном языке, ваши правки сохраним. Названия позиций остаются как введены.</span>
              {langMismatch && <span className="mt-1 block rounded-lg bg-warn/10 px-2 py-1.5 text-xs text-ink">{langMismatch}</span>}</label>
            <label className="sm:col-span-2"><span className="label">Условия</span><textarea rows={4} className="input" disabled={frozen} maxLength={4000} value={p.terms} onChange={(e) => set("terms", e.target.value)} /></label>
          </section>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <section className="card p-4" aria-label="Итоги">
            <h2 className="h2 mb-3">Итоги</h2>
            <dl className="space-y-1.5 text-sm">
              <div className="flex justify-between"><dt className="text-muted">Подытог</dt><dd className="num">{eur(totals.subtotal)}</dd></div>
              {totals.discount > 0 && <div className="flex justify-between"><dt className="text-muted">Скидка {p.discountPercent}%</dt><dd className="num">−{eur(totals.discount)}</dd></div>}
              {totals.vat && vat.mode !== "off" && vat.showLine && <div className="flex justify-between text-muted"><dt>{vat.mode === "included" ? "в т.ч. НДС (PVN)" : "НДС (PVN)"} {vat.rate}%</dt><dd className="num">{eur(totals.vat.vat)}</dd></div>}
              <div className="flex justify-between border-t border-line pt-2 text-[17px] font-bold"><dt>Итого</dt><dd className="num">{eur(totals.total)}</dd></div>
              {totals.prepay > 0 && <><div className="flex justify-between"><dt className="text-muted">Предоплата {p.prepayPercent}%</dt><dd className="num">{eur(totals.prepay)}</dd></div><div className="flex justify-between"><dt className="text-muted">Остаток</dt><dd className="num">{eur(totals.balance)}</dd></div></>}
            </dl>
            {vat.mode === "excluded" && <p className="mt-2 text-xs text-muted">Цены без НДС (PVN): налог добавляется сверху.</p>}
            {vat.mode !== "off" && !vat.showLine && <p className="mt-2 text-xs text-muted">Строка НДС (PVN) скрыта и в КП для клиента (Настройки → Реквизиты).</p>}
          </section>
          <section className="card space-y-2 p-4" aria-label="Действия с КП">
            <a className="btn-ghost w-full" href={`/q/${quote.token}`} target="_blank" rel="noopener noreferrer">Предпросмотр и печать</a>
            {quote.status === "draft" && <button className="btn-primary w-full" disabled={busy || p.lines.length === 0} onClick={openSend}>Отправить клиенту</button>}
            {quote.status === "sent" && <>
              <button className="btn-primary min-h-[44px] w-full" disabled={busy} onClick={() => setAcceptOpen(true)}>Клиент согласился</button>
              <button className="btn-ghost min-h-[44px] w-full" disabled={busy} onClick={() => copy(url)}>Скопировать ссылку</button>
              <button className="btn-ghost min-h-[44px] w-full" disabled={busy} onClick={async () => { if (await act("decline")) { toast.ok("КП отклонено"); router.refresh(); } }}>Клиент отказался</button>
              <details className="rounded-xl border border-line"><summary className="flex min-h-[44px] cursor-pointer items-center justify-center text-sm font-semibold text-muted">⋯ Ещё</summary>
                <div className="space-y-1 p-2"><button className="btn-quiet min-h-[44px] w-full" disabled={busy} onClick={async () => { const r = await act("new_version"); if (r) { toast.ok("Создана новая версия КП"); router.push(`/orders/${order.id}/quote`); router.refresh(); } }}>Новая версия</button>
                  {!quote.revokedAt && <button className="btn-quiet min-h-[44px] w-full" disabled={busy} onClick={() => setRevokeOpen(true)}>Отозвать ссылку</button>}</div></details>
            </>}
            {quote.status === "declined" && <button className="btn-primary w-full" disabled={busy} onClick={async () => { const r = await act("new_version"); if (r) { toast.ok("Создана новая версия КП"); router.push(`/orders/${order.id}/quote`); router.refresh(); } }}>Новая версия</button>}
            {quote.status === "accepted" && <p className="text-sm text-ok">КП принято. Сумма заказа зафиксирована: {eur(totals.total)}.</p>}
            {quote.status !== "draft" && quote.revokedAt && <button className="btn-quiet min-h-[44px] w-full" disabled={busy} onClick={async () => { if (await act("reissue")) { toast.ok("Выпущена новая ссылка"); router.refresh(); } }}>Перевыпустить ссылку</button>}
            {quote.status === "accepted" && !quote.revokedAt && <button className="btn-quiet min-h-[44px] w-full" disabled={busy} onClick={() => setRevokeOpen(true)}>Отозвать ссылку</button>}
            {quote.status === "declined" && !quote.revokedAt && <button className="btn-quiet min-h-[44px] w-full" disabled={busy} onClick={() => setRevokeOpen(true)}>Отозвать ссылку</button>}
            {quote.status !== "draft" && quote.revokedAt && <p className="text-xs text-muted">Ссылка отозвана: клиент видит «ссылка недействительна».</p>}
          </section>
        </aside>
      </div>

      <div className="fixed inset-x-0 z-30 flex items-center gap-3 border-t border-line bg-white/95 px-4 py-2.5 shadow-pop backdrop-blur lg:hidden" style={{ bottom: "calc(62px + env(safe-area-inset-bottom))" }}>
        <div className="min-w-0 flex-1"><div className="text-xs text-muted">Итого{totals.prepay > 0 ? `, предоплата ${eur(totals.prepay)}` : ""}</div><div className="num text-lg font-bold">{eur(totals.total)}</div></div>
        {quote.status === "draft" && <button className="btn-primary" disabled={busy || p.lines.length === 0} onClick={openSend}>Отправить</button>}
        {quote.status === "sent" && <button className="btn-primary min-h-[44px]" disabled={busy} onClick={() => setAcceptOpen(true)}>Клиент согласился</button>}
      </div>

      <Dialog open={sendOpen} onClose={() => !busy && setSendOpen(false)} persistent={busy} title={sent ? "Ссылка на КП готова" : "Отправить КП клиенту?"}
        description={sent ? "Ссылка активна. Отправьте её клиенту сами: из панели сообщение не уходит, пока не подключён WhatsApp." : "После отправки цены изменить нельзя — можно создать новую версию."}
        footer={sent ? <>
          {order.stage !== "quote" && order.stage !== "cancelled" && !["prepaid", "in_work", "ready", "delivery", "done"].includes(order.stage) && <button className="btn-ghost" onClick={() => moveStage("quote", "КП")}>Перевести заказ на этап «КП»</button>}
          <button className="btn-primary" onClick={() => setSendOpen(false)}>Готово</button></> : <>
          <button className="btn-quiet" onClick={() => setSendOpen(false)} disabled={busy}>Назад к правкам</button>
          <button className="btn-primary min-h-[44px]" data-autofocus onClick={doSend} disabled={busy || (companyBlocking && !sendAnyway)}>{busy ? "Отправляю…" : "Отправить: получить ссылку"}</button></>}>
        {!sent ? (
          <div className="space-y-2 text-sm">
            <p>Итого <b className="num">{eur(totals.total)}</b>{totals.prepay > 0 && <>, предоплата <b className="num">{eur(totals.prepay)}</b></>}. Позиций: {p.lines.length}.</p>
            {companyMissing.length > 0 && <p className="rounded-lg bg-warn/10 px-3 py-2">В реквизитах не заполнено: {companyMissing.join(", ")}. Клиент не увидит этих данных. <Link href="/settings/company" className="font-semibold text-primary hover:underline">Заполнить реквизиты</Link></p>}
            {companyBlocking && <label className="flex items-start gap-2 rounded-lg border border-bad/30 bg-bad/5 px-3 py-2"><input type="checkbox" className="mt-1 h-4 w-4" checked={sendAnyway} onChange={(e) => setSendAnyway(e.target.checked)} /><span>У КП не будет названия компании или контактов, клиенту будет некуда позвонить. Всё равно отправить.</span></label>}
            {urlIsLocal && <p className="rounded-lg bg-bad/10 px-3 py-2 text-bad" title="Переменная APP_URL">Ссылка пока работает только на этом компьютере. Укажите публичный адрес сайта в настройках сервера.</p>}
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <label className="block"><span className="label">Ссылка для клиента</span><input readOnly className="input num" value={sent.url} onFocus={(e) => e.currentTarget.select()} /></label>
            {urlIsLocal && <p className="rounded-lg bg-bad/10 px-3 py-2 text-bad" title="Переменная APP_URL">Ссылка пока работает только на этом компьютере: клиент её не откроет. Укажите публичный адрес сайта в настройках сервера.</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" onClick={() => copy(sent.url)}>Скопировать ссылку</button>
              <button className="btn-ghost" onClick={() => copy(msgText(sent.url), "Текст со ссылкой скопирован")}>Скопировать текст со ссылкой</button>
              {waHref(order.phone, msgText(sent.url)) ? <a className="btn-ghost" target="_blank" rel="noopener noreferrer" href={waHref(order.phone, msgText(sent.url))!}><Icon name="whatsapp" className="h-4 w-4" />WhatsApp</a> : <span className="self-center text-xs text-muted">У клиента нет пригодного телефона для WhatsApp</span>}
            </div>
          </div>
        )}
      </Dialog>

      <ConfirmDialog open={acceptOpen} onClose={() => setAcceptOpen(false)} busy={busy} title="Клиент согласился с КП?"
        description={`Сумма заказа станет ${eur(totals.total)}${totals.prepay > 0 ? `, ожидается предоплата ${eur(totals.prepay)}` : ""}. Цены в этой версии менять будет нельзя.`}
        confirmLabel="Да, согласился" onConfirm={async () => { await doAccept(); setAcceptOpen(false); }} />
      <ConfirmDialog open={revokeOpen} onClose={() => setRevokeOpen(false)} busy={busy} danger title="Отозвать ссылку на КП?"
        description="Клиент, открывший ссылку, увидит «ссылка недействительна». Позже можно выпустить новую ссылку."
        confirmLabel="Отозвать ссылку" onConfirm={async () => { if (await act("revoke")) { setRevokeOpen(false); toast.ok("Ссылка отозвана"); router.refresh(); } else setRevokeOpen(false); }} />

      <Dialog open={!!acceptedInfo} onClose={() => setAcceptedInfo(null)} title="КП принято" description={acceptedInfo ? `Сумма заказа №${order.number} теперь ${eur(acceptedInfo.total)}.` : undefined}
        footer={<>
          <button className="btn-quiet" onClick={() => setAcceptedInfo(null)}>Позже</button>
          {order.stage === "quote" || order.stage === "measure" || order.stage === "new" ? <button className="btn-ghost" onClick={async () => { await moveStage("prepaid", "Предоплата"); }}>Перевести на «Предоплата»</button> : null}
          <button className="btn-primary" onClick={() => router.push(`/orders/${order.id}?pay=1`)}>Принять предоплату{acceptedInfo && acceptedInfo.prepay > 0 ? ` ${eur(acceptedInfo.prepay)}` : ""}</button>
        </>}>
        <p className="text-sm text-muted">Этап заказа сам не меняется: переведите его, когда клиент подтвердит и внесёт предоплату.</p>
      </Dialog>
    </div>
  );
}
