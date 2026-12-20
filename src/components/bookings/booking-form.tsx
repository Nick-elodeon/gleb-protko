"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon, Pill } from "@/components/ui";
import { DateTimeField } from "@/components/ui/date-time-field";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { parseMoney } from "@/lib/money";
import { rigaLocalToIso, toRigaLocalInput } from "@/components/ui/datetime";
import { t } from "@/i18n";

export type FormService = { key: string; name: string; resourceKey: string; durationMin: number; price: number | null };
export type FormResource = { key: string; name: string; capacity: number };
type PassOpt = { id: string; title: string; remaining: number | null; validUntil: string | null; status: string };
type Found = { id: string; name: string; phone: string | null; igUsername: string | null; visits: number; passes: PassOpt[] };
type Warn = { code: string; text: string };

export type BookingFormProps = {
  services: FormService[]; resources: FormResource[];
  hoursConfirmed: boolean;
  initial?: { contact?: Found | null; startsAt?: string | null; resourceKey?: string | null };
  /** Called after a successful save (sheet closes); default navigates to the day. */
  onDone?: (id: string, day: string) => void;
  onCancel?: () => void;
  /** Sticky bottom bar (full screen on mobile). */
  sticky?: boolean;
  /** Page (not sheet): lift the sticky bar above the mobile tab bar. */
  aboveNav?: boolean;
};

export function BookingForm({ services, resources, hoursConfirmed, initial, onDone, onCancel, sticky = true, aboveNav }: BookingFormProps) {
  const router = useRouter();
  const toast = useToast();
  const clientId = useRef(typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : "");
  const [contact, setContact] = useState<Found | null>(initial?.contact ?? null);
  const [mode, setMode] = useState<"find" | "new">(initial?.contact ? "find" : "find");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [exact, setExact] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [serviceKey, setServiceKey] = useState(services[0]?.key ?? "");
  const [resourceKey, setResourceKey] = useState<string>(initial?.resourceKey && resources.some((r) => r.key === initial.resourceKey) ? initial.resourceKey : "");
  const [startsAt, setStartsAt] = useState<string | null>(initial?.startsAt ?? null);
  const [guests, setGuests] = useState("1");
  const [payMode, setPayMode] = useState<"onsite" | "paid" | "pass">("onsite");
  const [passId, setPassId] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<"cash" | "card" | "transfer">("cash");
  const [note, setNote] = useState("");
  const [warnings, setWarnings] = useState<Warn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const svc = services.find((s) => s.key === serviceKey);
  const effectiveResource = resourceKey || svc?.resourceKey || "";
  const price = svc?.price ?? null;

  // service change -> default amount and resource
  useEffect(() => { if (payMode === "paid" && !amount && price) setAmount(String(price * (Number(guests) || 1)).replace(".", ",")); }, [payMode, price]); // eslint-disable-line react-hooks/exhaustive-deps

  // contact search (debounced)
  useEffect(() => {
    if (mode !== "find" || contact || q.trim().length < 2) { setFound([]); setExact(null); return; }
    const t = setTimeout(async () => {
      try {
        const r = await api<{ contacts: Found[]; exactPhoneMatch: string | null }>(`/api/bookings/contacts?q=${encodeURIComponent(q.trim())}`);
        setFound(r.contacts); setExact(r.exactPhoneMatch);
      } catch { setFound([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [q, mode, contact]);

  // phone typed for a new contact: warn when somebody already has it
  const [dupe, setDupe] = useState<Found | null>(null);
  useEffect(() => {
    if (mode !== "new" || newPhone.replace(/\D/g, "").length < 8) { setDupe(null); return; }
    const t = setTimeout(async () => {
      try {
        const r = await api<{ contacts: Found[]; exactPhoneMatch: string | null }>(`/api/bookings/contacts?q=${encodeURIComponent(newPhone.trim())}`);
        setDupe(r.contacts.find((c) => c.id === r.exactPhoneMatch) ?? null);
      } catch { setDupe(null); }
    }, 300);
    return () => clearTimeout(t);
  }, [newPhone, mode]);

  const usable = (contact?.passes ?? []).filter((p) => p.status !== "expired");
  useEffect(() => { if (payMode === "pass" && !passId && usable[0]) setPassId(usable[0].id); }, [payMode, contact]); // eslint-disable-line react-hooks/exhaustive-deps

  const body = useMemo(() => ({
    clientId: clientId.current || undefined,
    ...(contact ? { contactId: contact.id } : { newContact: { name: newName.trim(), phone: newPhone.trim() || undefined } }),
    serviceKey, resourceKey: effectiveResource || undefined, startsAt: startsAt ?? "", guests: Number(guests) || 1, payMode,
    ...(payMode === "pass" ? { passId } : {}),
    ...(payMode === "paid" ? { amountCents: parseMoney(amount) ?? 0, method } : {}),
    note: note.trim() || undefined,
  }), [contact, newName, newPhone, serviceKey, effectiveResource, startsAt, guests, payMode, passId, amount, method, note]);

  // live warnings through a dry run
  useEffect(() => {
    setError(null);
    if (!startsAt || !serviceKey || (!contact && !newName.trim() && !newPhone.trim())) { setWarnings([]); return; }
    const t = setTimeout(async () => {
      try {
        const r = await api<{ warnings: Warn[] }>("/api/bookings", { method: "POST", body: { ...body, dryRun: true } });
        setWarnings(r.warnings);
      } catch (e) { setWarnings([]); setError(errorMessage(e)); }
    }, 350);
    return () => clearTimeout(t);
  }, [body, startsAt, serviceKey, contact, newName, newPhone]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!contact && !newName.trim() && !newPhone.trim()) { setError("Выберите клиента из списка или введите имя и телефон нового."); return; }
    if (!startsAt) { setError("Укажите дату и время начала."); return; }
    setBusy(true); setError(null);
    try {
      const r = await api<{ id: string }>("/api/bookings", { method: "POST", body: { ...body, acknowledge: warnings.map((w) => w.code) } });
      toast.ok("Запись создана");
      const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(new Date(startsAt));
      if (onDone) onDone(r.id, day); else router.push(`/bookings?d=${day}`);
      router.refresh();
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  const timeBox = useRef<HTMLDivElement>(null);
  const rigaDay = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);
  const pickDay = (offset: 0 | 1) => {
    const hadTime = !!startsAt;
    const base = startsAt ? new Date(startsAt) : new Date(Math.ceil((Date.now() + 60_000) / 3600_000) * 3600_000);
    const hm = toRigaLocalInput(base).split("T")[1] ?? "12:00";
    const today = rigaDay(new Date());
    const day = offset === 0 ? today : rigaDay(new Date(new Date(`${today}T12:00:00Z`).getTime() + 86400_000));
    const iso = rigaLocalToIso(`${day}T${hm}`);
    if (!iso) return;
    setStartsAt(iso);
    if (!hadTime) requestAnimationFrame(() => { const el = timeBox.current?.querySelector<HTMLInputElement>('input[aria-label$="время, 24 часа"]'); el?.focus(); el?.select(); });
  };
  const pickedDay = startsAt ? rigaDay(new Date(startsAt)) : "";
  const chipCls = (on: boolean) => clsx("min-h-[44px] rounded-full border px-3.5 text-sm font-semibold", on ? "border-primary bg-primary/10 text-primary" : "border-line text-muted hover:bg-stone");

  const resName = (k: string) => resources.find((r) => r.key === k)?.name ?? k;

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col" noValidate>
      <div className="flex-1 space-y-5 pb-28 lg:pb-4">
        {!hoursConfirmed && (
          <p className="rounded-lg border border-warn/30 bg-warn/[0.06] px-3 py-2 text-xs text-ink-2">Часы работы в настройках пока стандартные: <a href="/settings/schedule" className="font-semibold text-primary">проверьте расписание</a>, чтобы предупреждения о часах были точными.</p>
        )}

        <section aria-labelledby="f-client">
          <h3 id="f-client" className="label">Клиент</h3>
          {contact ? (
            <div className="flex items-center gap-3 rounded-xl border border-line bg-stone/60 px-3 py-2.5">
              <div className="min-w-0 flex-1"><div className="truncate font-semibold">{contact.name || "Без имени"}</div><div className="num text-xs text-muted">{contact.phone ?? "телефон не указан"}{contact.visits ? ` · визитов: ${contact.visits}` : ""}</div></div>
              <button type="button" className="btn-quiet" onClick={() => { setContact(null); setPassId(""); if (payMode === "pass") setPayMode("onsite"); }}>Другой</button>
            </div>
          ) : mode === "find" ? (
            <div>
              <div className="relative"><Icon name="search" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <input className="input pl-9" placeholder="Имя, телефон или @instagram" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" aria-label="Поиск клиента" /></div>
              {found.length > 0 && (
                <ul className="mt-2 divide-y divide-line overflow-hidden rounded-xl border border-line bg-white">
                  {found.map((c) => (
                    <li key={c.id}><button type="button" onClick={() => { setContact(c); setQ(""); setFound([]); }} className="row-link w-full text-left">
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{c.name || "Без имени"}</span><span className="num block text-xs text-muted">{c.phone ?? "—"}{c.igUsername ? ` · @${c.igUsername}` : ""}</span></span>
                      {c.passes.length > 0 && <Pill tone="neutral">абонемент</Pill>}
                    </button></li>
                  ))}
                </ul>
              )}
              {q.trim().length >= 2 && found.length === 0 && <p className="mt-2 text-xs text-muted">Никого не нашли.</p>}
              <button type="button" className="mt-2 text-sm font-semibold text-primary" onClick={() => { setMode("new"); setNewName(/\d{5,}/.test(q) ? "" : q); setNewPhone(/\d{5,}/.test(q) ? q : ""); }}>+ Новый клиент</button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <input className="input" placeholder="Имя" aria-label="Имя нового клиента" maxLength={120} value={newName} onChange={(e) => setNewName(e.target.value)} />
                <input className="input num" placeholder="+371 20000000" aria-label="Телефон нового клиента" inputMode="tel" maxLength={40} value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
              </div>
              {dupe && (
                <div role="alert" className="rounded-lg border border-warn/30 bg-warn/[0.06] p-3 text-sm">
                  Клиент с таким телефоном уже есть: <b>{dupe.name || "без имени"}</b>. Чтобы не создавать дубль, выберите его.
                  <button type="button" className="ml-2 font-semibold text-primary" onClick={() => { setContact(dupe); setMode("find"); }}>Выбрать</button>
                </div>
              )}
              <button type="button" className="text-sm font-semibold text-primary" onClick={() => { setMode("find"); setDupe(null); }}>← Выбрать из списка</button>
            </div>
          )}
        </section>

        <section className="grid gap-3 sm:grid-cols-2" aria-label="Что и когда">
          <div>
            <label className="label" htmlFor="f-service">Услуга</label>
            <select id="f-service" className="input" value={serviceKey} onChange={(e) => { setServiceKey(e.target.value); setResourceKey(""); setAmount(""); }}>
              {services.map((s) => <option key={s.key} value={s.key}>{s.name}, {s.durationMin} мин{s.price ? `, ${String(s.price).replace(".", ",")} €` : ""}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="f-res">Ресурс</label>
            <select id="f-res" className="input" value={effectiveResource} onChange={(e) => setResourceKey(e.target.value)}>
              {resources.map((r) => <option key={r.key} value={r.key}>{r.name} (мест: {r.capacity})</option>)}
            </select>
          </div>
          <div className="sm:col-span-2" ref={timeBox}>
            <DateTimeField label="Начало" required value={startsAt} onChange={setStartsAt} />
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={t("bookings.form.quickDay")}>
              <button type="button" aria-pressed={pickedDay === rigaDay(new Date())} className={chipCls(pickedDay === rigaDay(new Date()))} onClick={() => pickDay(0)}>{t("bookings.form.today")}</button>
              <button type="button" aria-pressed={pickedDay === rigaDay(new Date(Date.now() + 86400_000))} className={chipCls(pickedDay === rigaDay(new Date(Date.now() + 86400_000)))} onClick={() => pickDay(1)}>{t("bookings.form.tomorrow")}</button>
              <button type="button" className="min-h-[44px] rounded-full border border-line px-3.5 text-sm font-semibold text-muted hover:bg-stone" onClick={() => { const t = new Date(Math.ceil((Date.now() + 3600_000) / 300_000) * 300_000); setStartsAt(t.toISOString()); }}>Через час</button>
              {startsAt && <button type="button" className="min-h-[44px] rounded-full border border-line px-3.5 text-sm font-semibold text-muted hover:bg-stone" onClick={() => { setStartsAt(new Date(new Date(startsAt).getTime() + 86400_000).toISOString()); }}>Завтра в то же время</button>}
            </div>
          </div>
          <div>
            <label className="label" htmlFor="f-guests">Гостей</label>
            <input id="f-guests" type="number" min={1} max={30} inputMode="numeric" className="input num" value={guests} onChange={(e) => setGuests(e.target.value)} />
          </div>
          {svc && startsAt && <p className="self-end text-xs text-muted">Закончится в {new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(new Date(startsAt).getTime() + svc.durationMin * 60_000))} · {resName(effectiveResource)}</p>}
        </section>

        <section aria-labelledby="f-pay">
          <h3 id="f-pay" className="label">Оплата</h3>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-labelledby="f-pay">
            {([["onsite", "На месте"], ["paid", "Оплачено"], ["pass", "Абонемент"]] as const).map(([k, l]) => (
              <button key={k} type="button" role="radio" aria-checked={payMode === k} onClick={() => setPayMode(k)}
                className={clsx("min-h-[44px] rounded-[10px] border px-2 text-sm font-semibold transition", payMode === k ? "border-primary bg-primary/10 text-primary" : "border-line bg-white text-ink hover:bg-stone")}>{l}</button>
            ))}
          </div>
          {payMode === "onsite" && <p className="mt-2 text-xs text-muted">{t("bookings.form.onsiteHint")}</p>}
          {payMode === "paid" && (
            <div className="mt-3 grid grid-cols-2 gap-2">
              <div><label className="label" htmlFor="f-amount">Сумма, €</label><input id="f-amount" className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="25" /></div>
              <div><label className="label" htmlFor="f-method">Способ</label><select id="f-method" className="input" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}><option value="cash">Наличные</option><option value="card">Карта</option><option value="transfer">Перевод</option></select></div>
            </div>
          )}
          {payMode === "pass" && (
            <div className="mt-3">
              {!contact ? <p className="text-sm text-muted">Сначала выберите существующего клиента: абонемент привязан к нему.</p>
                : usable.length === 0 ? <p className="text-sm text-bad-text">Нет действующих абонементов. Продайте его в карточке клиента.</p>
                : (<><label className="label" htmlFor="f-pass">Абонемент</label>
                  <select id="f-pass" className="input" value={passId} onChange={(e) => setPassId(e.target.value)}>
                    {usable.map((p) => <option key={p.id} value={p.id}>{p.title}: {p.remaining === null ? "безлимит" : `осталось ${p.remaining}`}{p.validUntil ? `, до ${p.validUntil.split("-").reverse().join(".")}` : ""}</option>)}
                  </select></>)}
            </div>
          )}
        </section>

        <div>
          <label className="label" htmlFor="f-note">Заметка</label>
          <textarea id="f-note" rows={2} maxLength={1000} className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Например: первый раз, боится холода" />
        </div>

        {warnings.length > 0 && (
          <ul role="status" className="space-y-1.5">
            {warnings.map((w) => <li key={w.code} className="flex gap-2 rounded-lg border border-warn/30 bg-warn/[0.06] px-3 py-2 text-sm text-ink-2"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-warn-text" />{w.text}</li>)}
          </ul>
        )}
        {error && !warnings.some((w) => w.text.slice(0, 25) === error.slice(0, 25)) && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm font-semibold text-bad-text">{error}</p>}
      </div>

      <div className={clsx("flex items-center justify-end gap-2 border-t border-line bg-white py-3", sticky && (aboveNav ? "sticky bottom-[64px] lg:bottom-0" : "sticky bottom-0"), sticky && "-mx-1 px-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]")}>
        {onCancel && <button type="button" className="btn-ghost" onClick={onCancel}>Отмена</button>}
        <button type="submit" disabled={busy} className="btn-primary min-h-[44px] flex-1 sm:flex-none sm:min-w-[200px]">
          {busy ? "Записываю…" : warnings.length ? "Записать, несмотря на предупреждения" : "Записать"}
        </button>
      </div>
    </form>
  );
}
