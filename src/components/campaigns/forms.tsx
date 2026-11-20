"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api as request } from "@/lib/api-client";
import { BizDot } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm";
import { DateTimeField } from "@/components/ui/date-time-field";
import { useToast } from "@/components/ui/toast";
import { useSubmit, useClientKey } from "@/components/crm/use-submit";

type Seg = { inactiveDays?: number; minVisits?: number; tags?: string[]; hasOrderKind?: "cleaning" | "sewing"; language?: "lv" | "ru" | "en" };
type Chan = "whatsapp" | "email" | "telegram";
const PRESETS: Record<string, { business: "polar" | "homestory"; name: string; seg: Seg; text: string }> = {
  winback: { business: "polar", name: "Возврат гостей", seg: { inactiveDays: 30, minVisits: 2 }, text: "{имя}, давно не виделись в Polar! На этой неделе есть свободные слоты в купели и сауне. Ответьте на это сообщение, и мы подберём время." },
  cleaning: { business: "homestory", name: "Сезонная химчистка", seg: { hasOrderKind: "cleaning" }, text: "{имя}, весна — лучшее время освежить шторы. Заберём, почистим и повесим обратно. Ответьте на это сообщение, и мы предложим дату." },
};
export type EditCampaign = { id: string; business: "polar" | "homestory"; name: string; channel: Chan | "sms"; segment: Seg; text: string; scheduledAt: string | null };

export function CampaignWizard({ scope, preset, isOwner, editing }: { scope: "all" | "polar" | "homestory"; preset?: string; isOwner: boolean; editing?: EditCampaign }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const key = useClientKey();
  const p = !editing && preset ? PRESETS[preset] : undefined;
  const [business, setBusiness] = useState<"polar" | "homestory" | "">(editing?.business ?? p?.business ?? (scope === "all" ? "" : scope));
  const [name, setName] = useState(editing?.name ?? p?.name ?? "");
  const [seg, setSeg] = useState<Seg>(editing?.segment ?? p?.seg ?? {});
  const [channel, setChannel] = useState<Chan>((editing?.channel as Chan) ?? "whatsapp");
  const [text, setText] = useState(editing?.text ?? p?.text ?? "");
  const [when, setWhen] = useState<string | null>(editing?.scheduledAt ?? null);
  const [count, setCount] = useState<{ n: number; sample: string[]; ready: boolean } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!business) return;
    const t = setTimeout(async () => {
      try {
        const r = await request<{ recipients: number; sample: string[]; channelReady: boolean }>("/api/campaigns", { method: "POST", body: { business, name: name || "черновик", channel, segment: seg, text: text || ".", preview: true } });
        setCount({ n: r?.recipients ?? 0, sample: r?.sample ?? [], ready: !!r?.channelReady });
      } catch { setCount(null); }
    }, 250);
    return () => clearTimeout(t);
  }, [business, seg, channel, name, text]);
  const num = (v: string) => (v ? Number(v) : undefined);
  const ready = count?.ready ?? false;
  const valid = !!business && !!name.trim() && !!text.trim();

  /** mode: draft — just save; send — save and send now; prepare — save for manual sending. */
  const save = (mode: "draft" | "send" | "prepare") => run(async () => {
    setErr(null);
    try {
      let id = editing?.id;
      if (editing) {
        await request(`/api/campaigns/${editing.id}`, { method: "PATCH", body: { name, channel, segment: seg, text, scheduledAt: mode === "draft" && ready ? when : null } });
      } else {
        const r = await request<{ campaign: { id: string } }>("/api/campaigns", { method: "POST", body: { business, name, channel, segment: seg, text, clientKey: key.get(), prepare: mode === "prepare", scheduledAt: mode === "draft" && ready ? when : null } });
        id = r?.campaign.id;
      }
      if (mode === "send" && id) await request(`/api/campaigns/${id}`, { method: "POST", body: { action: "send" } });
      if (mode === "prepare" && id && editing) await request(`/api/campaigns/${id}`, { method: "POST", body: { action: "prepare" } });
      key.renew();
      toast.ok(mode === "send" ? "Рассылка поставлена в очередь" : mode === "prepare" ? "Рассылка подготовлена" : "Черновик сохранён");
      router.push(id && mode !== "draft" ? `/campaigns/${id}` : "/campaigns"); router.refresh();
    } catch (e) { setErr(e instanceof Error ? e.message : "Не удалось сохранить рассылку"); setConfirm(false); }
  });
  const step = (n: number, title: string, children: React.ReactNode, disabled = false) => (
    <section className={clsx("card p-5", disabled && "pointer-events-none opacity-50")}>
      <h2 className="mb-4 flex items-center gap-2.5 font-semibold"><span className="num flex h-6 w-6 items-center justify-center rounded-full bg-ink text-xs text-white">{n}</span>{title}</h2>
      {children}
    </section>
  );
  return (
    <div className="space-y-4">
      {step(1, "Кому", (
        <div className="grid gap-4 sm:grid-cols-2">
          {!editing && <div className="flex gap-2 sm:col-span-2">
            {(["polar", "homestory"] as const).map((b) => (
              <button key={b} type="button" onClick={() => setBusiness(b)} className={clsx("flex min-h-[44px] items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold", business === b ? "border-primary bg-primary/[0.06]" : "border-line hover:bg-stone")}>
                <BizDot biz={b} />{b === "polar" ? "Polar Recovery Club" : "HomeStory"}
              </button>
            ))}
          </div>}
          {business === "polar" && <>
            <label><span className="label">Не были дольше, дней</span><input type="number" min={1} className="input num" value={seg.inactiveDays ?? ""} onChange={(e) => setSeg({ ...seg, inactiveDays: num(e.target.value) })} /></label>
            <label><span className="label">Визитов не меньше</span><input type="number" min={0} className="input num" value={seg.minVisits ?? ""} onChange={(e) => setSeg({ ...seg, minVisits: num(e.target.value) })} /></label>
          </>}
          {business === "homestory" && <label><span className="label">Были заказы</span>
            <select className="input" value={seg.hasOrderKind ?? ""} onChange={(e) => setSeg({ ...seg, hasOrderKind: (e.target.value || undefined) as Seg["hasOrderKind"] })}>
              <option value="">Любые клиенты</option><option value="cleaning">Химчистка</option><option value="sewing">Пошив</option></select></label>}
          <label><span className="label">Язык</span><select className="input" value={seg.language ?? ""} onChange={(e) => setSeg({ ...seg, language: (e.target.value || undefined) as Seg["language"] })}>
            <option value="">Любой</option><option value="lv">Латышский</option><option value="ru">Русский</option><option value="en">Английский</option></select></label>
          <label><span className="label">Теги через запятую</span><input className="input" value={seg.tags?.join(", ") ?? ""} onChange={(e) => setSeg({ ...seg, tags: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} placeholder="vip" /></label>
          <div className="rounded-lg bg-stone px-3 py-2.5 text-sm sm:col-span-2" aria-live="polite">
            {count ? (count.n === 0
              ? <>Под эти условия никто не попадает. Получают только клиенты, которые дали согласие на рассылки именно в этом канале: ослабьте условия или смените канал.</>
              : <><span className="num font-semibold">{count.n}</span> получателей с согласием на этот канал{count.sample.length > 0 && <span className="text-muted">: {count.sample.join(", ")}{count.n > count.sample.length ? "…" : ""}</span>}</>)
              : "Выберите бизнес, чтобы посчитать аудиторию"}
          </div>
        </div>
      ))}
      {step(2, "Что отправить", (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label><span className="label">Название (для вас)</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например, возврат гостей ноябрь" /></label>
            <label><span className="label">Канал</span><select className="input" value={channel} onChange={(e) => setChannel(e.target.value as Chan)}><option value="whatsapp">WhatsApp</option><option value="email">Почта</option><option value="telegram">Telegram</option></select></label>
          </div>
          <label className="block"><span className="label">Текст. {"{имя}"} подставится само</span><textarea rows={5} className="input" value={text} onChange={(e) => setText(e.target.value)} /></label>
          {channel === "whatsapp" && <p className="text-xs text-muted">Рекламные сообщения в WhatsApp вне 24-часового окна уходят только как утверждённые Meta шаблоны категории «Маркетинг» и оплачиваются за каждое сообщение.</p>}
          <div className="rounded-xl bg-[#E7F3EC] p-3"><div className="ml-auto max-w-[80%] whitespace-pre-wrap rounded-xl rounded-br-sm bg-white px-3 py-2 text-sm shadow-sm">{text.replace(/\{имя\}/g, count?.sample[0]?.split(" ")[0] ?? "Анна") || "Предпросмотр сообщения"}</div></div>
        </div>
      ), !business)}
      {count && !ready && (
        <p className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2.5 text-sm">Канал «{channel === "whatsapp" ? "WhatsApp" : channel === "email" ? "Почта" : "Telegram"}» пока не подключён, автоматически отправить нельзя. Нажмите «Подготовить вручную»: получите список получателей с готовыми текстами и ссылками WhatsApp.</p>
      )}
      {ready && isOwner && (
        <div className="card p-5"><h2 className="mb-2 font-semibold">Когда отправить</h2>
          <DateTimeField value={when} onChange={setWhen} label="Запланировать (необязательно)" />
          <p className="mt-2 text-xs text-muted">Сообщения уходят только с 09:00 до 20:00 по Риге. Без даты рассылка останется черновиком.</p></div>
      )}
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
      <div className="flex flex-wrap gap-2">
        <button disabled={!valid || busy} onClick={() => save("draft")} className="btn-ghost min-h-[44px]">{busy ? "Сохраняю…" : when && ready ? "Запланировать" : "Сохранить черновик"}</button>
        {!ready && count && <button disabled={!valid || busy || !count.n} onClick={() => save("prepare")} className="btn-primary min-h-[44px]">Подготовить вручную</button>}
        {ready && isOwner && <button disabled={!valid || busy || !count?.n} onClick={() => setConfirm(true)} className="btn-primary min-h-[44px]">Отправить сейчас</button>}
      </div>
      <Dialog open={confirm} onClose={() => setConfirm(false)} title={`Отправить ${count?.n ?? 0} получателям?`}
        description="Рассылку нельзя отменить после отправки. Сообщения уйдут с 09:00 до 20:00 по Риге."
        footer={<><button className="btn-quiet min-h-[44px]" onClick={() => setConfirm(false)}>Отмена</button><button className="btn-primary min-h-[44px]" disabled={busy} onClick={() => save("send")}>{busy ? "Отправляю…" : "Отправить"}</button></>} />
    </div>
  );
}

/** Row actions of a campaign in the list. */
export function CampaignActions({ id, status, isOwner }: { id: string; status: string; isOwner: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [del, setDel] = useState(false);
  const editable = ["draft", "scheduled", "prepared", "failed"].includes(status);
  if (!editable) return null;
  return (
    <div className="flex shrink-0 gap-1 text-xs">
      <a href={`/campaigns/${id}/edit`} className="btn-quiet min-h-[44px] px-2 font-semibold text-primary">Изменить</a>
      <button type="button" className="btn-quiet min-h-[44px] px-2 font-semibold text-bad-text" onClick={() => setDel(true)} disabled={busy}>Удалить</button>
      <Dialog open={del} onClose={() => setDel(false)} title="Удалить рассылку?" description="Рассылка исчезнет из списка. Отправленные ранее сообщения останутся в переписках."
        footer={<><button className="btn-quiet min-h-[44px]" onClick={() => setDel(false)}>Отмена</button>
          <button className="btn-primary min-h-[44px]" disabled={busy} onClick={() => run(async () => { try { await request(`/api/campaigns/${id}`, { method: "DELETE" }); toast.ok("Рассылка удалена"); setDel(false); router.refresh(); } catch (e) { toast.error(e, "Не удалось удалить рассылку"); } })}>Удалить</button></>} />
    </div>
  );
}

export function AutomationRow({ a }: { a: { id: string; name: string; text: string; enabled: boolean; trigger: string; param: string; sent30d: number; business: "polar" | "homestory" } }) {
  const router = useRouter();
  const toast = useToast();
  const [on, setOn] = useState(a.enabled);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(a.text);
  const { busy, run } = useSubmit();
  const when: Record<string, string> = { booking_before: `за ${a.param} ч до визита`, visit_after: `через ${a.param} ч после визита`, inactive: `${a.param} дней без визита`, lead_new: "сразу после новой заявки", order_done_after: `через ${a.param} дней после химчистки` };
  return (
    <li className={clsx("rail px-4 py-3", a.business === "polar" ? "rail-polar" : "rail-homestory")}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <button onClick={() => setOpen(!open)} className="min-h-[44px] text-left text-sm font-semibold hover:text-primary">{a.name}</button>
          <div className="text-xs text-muted">{when[a.trigger] ?? a.trigger}, отправлено за 30 дней: <span className="num">{a.sent30d}</span></div>
        </div>
        <label className="relative inline-flex cursor-pointer items-center" title={on ? "Включено" : "Выключено"}>
          <input type="checkbox" className="peer sr-only" checked={on} onChange={(e) => {
            const v = e.target.checked; setOn(v);
            void request(`/api/automations/${a.id}`, { method: "PATCH", body: { enabled: v } }).then(() => router.refresh(), (x) => { setOn(!v); toast.error(x, "Не удалось переключить автосообщение"); });
          }} />
          <span className="h-6 w-10 rounded-full bg-stone-3 transition-colors peer-checked:bg-ok peer-focus-visible:ring-2 peer-focus-visible:ring-primary/40" />
          <span className="absolute left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4" />
          <span className="sr-only">{a.name}</span>
        </label>
      </div>
      {open && (
        <div className="mt-3 space-y-2">
          <textarea rows={3} className="input" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn-primary min-h-[44px] py-1.5 text-[13px]" disabled={text === a.text || !text.trim() || busy}
            onClick={() => run(async () => { try { await request(`/api/automations/${a.id}`, { method: "PATCH", body: { text } }); toast.ok("Текст сохранён"); router.refresh(); } catch (x) { toast.error(x, "Не удалось сохранить текст"); } })}>Сохранить текст</button>
        </div>
      )}
    </li>
  );
}

const LANGS = [["ru", "Русский"], ["lv", "Латышский"], ["en", "Английский"]] as const;
type Tpl = { id: string; business: "polar" | "homestory"; title: string; text: string; language: "lv" | "ru" | "en"; shortcut: string | null };

export function TemplateForm({ scope, editing, onDone }: { scope: "all" | "polar" | "homestory"; editing?: Tpl; onDone?: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const key = useClientKey();
  const [f, setF] = useState({ business: editing?.business ?? (scope === "all" ? "polar" : scope), title: editing?.title ?? "", text: editing?.text ?? "", language: editing?.language ?? "ru", shortcut: editing?.shortcut ?? "" });
  return (
    <form className="card grid gap-3 p-4 sm:grid-cols-[160px_1fr]" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        try {
          if (editing) await request("/api/templates", { method: "PATCH", body: { id: editing.id, ...f } });
          else await request("/api/templates", { method: "POST", body: f });
          key.renew(); toast.ok(editing ? "Шаблон сохранён" : "Шаблон добавлен");
          if (!editing) setF({ ...f, title: "", text: "", shortcut: "" });
          onDone?.(); router.refresh();
        } catch (x) { toast.error(x, "Не удалось сохранить шаблон"); }
      });
    }}>
      <select aria-label="Бизнес" className="input" value={f.business} disabled={!!editing} onChange={(e) => setF({ ...f, business: e.target.value as "polar" })}><option value="polar">Polar</option><option value="homestory">HomeStory</option></select>
      <input required aria-label="Название" className="input" placeholder="Название, например «Адрес и как добраться»" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      <select aria-label="Язык" className="input" value={f.language} onChange={(e) => setF({ ...f, language: e.target.value as "ru" })}>{LANGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <input aria-label="Быстрая команда" className="input" placeholder="Быстрая команда, например /адрес (необязательно)" value={f.shortcut} onChange={(e) => setF({ ...f, shortcut: e.target.value })} />
      <textarea required aria-label="Текст шаблона" rows={3} className="input sm:col-span-2" placeholder="Текст шаблона. Подставляется само: {имя}, {дата}, {сумма}, {адрес}" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
      <div className="flex gap-2 sm:col-span-2">
        <button className="btn-primary min-h-[44px]" disabled={busy || !f.title.trim() || !f.text.trim()}>{busy ? "Сохраняю…" : editing ? "Сохранить" : "Добавить шаблон"}</button>
        {editing && <button type="button" className="btn-quiet min-h-[44px]" onClick={onDone}>Отмена</button>}
      </div>
    </form>
  );
}

export function TemplateItem({ t }: { t: Tpl }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);
  if (edit) return <li className="p-3"><TemplateForm scope={t.business} editing={t} onDone={() => setEdit(false)} /></li>;
  return (
    <li className={clsx("rail flex items-start gap-2 px-4 py-3", t.business === "polar" ? "rail-polar" : "rail-homestory")}>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold">{t.title} <span className="text-xs font-normal uppercase text-muted">{t.language}</span>{t.shortcut && <span className="num ml-2 text-xs font-normal text-muted">{t.shortcut}</span>}</div>
        <div className="whitespace-pre-line text-sm text-muted">{t.text}</div>
      </div>
      <button type="button" className="btn-quiet min-h-[44px] px-2 text-xs font-semibold text-primary" onClick={() => setEdit(true)}>Изменить</button>
      <button type="button" disabled={busy} className="btn-quiet min-h-[44px] px-2 text-xs font-semibold text-bad-text" onClick={() => setDel(true)}>Удалить</button>
      <ConfirmDialog open={del} onClose={() => setDel(false)} busy={busy} danger title={`Удалить шаблон «${t.title}»?`} confirmLabel="Удалить"
        onConfirm={() => run(async () => { try { await request(`/api/templates?id=${t.id}`, { method: "DELETE" }); toast.ok("Шаблон удалён"); setDel(false); router.refresh(); } catch (x) { toast.error(x, "Не удалось удалить шаблон"); } })} />
    </li>
  );
}
