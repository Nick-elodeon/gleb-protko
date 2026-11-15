"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { copyText } from "@/components/inbox/thread";
import { Avatar } from "@/components/ui";

type Job = "owner" | "admin" | "manager" | "master" | "smm";
type Role = "owner" | "manager" | "staff" | "viewer";
type Biz = "polar" | "homestory";
type Flags = { finance: boolean; health: boolean; export: boolean; approve: boolean };
export type Person = { id: string; email: string; name: string; role: Role; job: string; businesses: Biz[]; active: boolean; flags: Flags; approveLimitCents: number | null; telegramLinked: boolean; openTasks: number };

const JOBS: { v: Job; label: string; hint: string }[] = [
  { v: "admin", label: "Администратор", hint: "записи, приход клиентов, переписка" },
  { v: "manager", label: "Менеджер", hint: "клиенты, сделки, заказы" },
  { v: "master", label: "Мастер", hint: "свои задачи и выезды" },
  { v: "smm", label: "SMM", hint: "контент и маркетинг" },
  { v: "owner", label: "Владелец", hint: "всё, включая настройки" },
];
const JOB_LABEL: Record<string, string> = Object.fromEntries(JOBS.map((j) => [j.v, j.label]));
const ROLE: Record<Role, string> = { owner: "Владелец: всё", manager: "Менеджер: все клиенты и задачи", staff: "Сотрудник: только свои задачи", viewer: "Только просмотр" };
const roleForJob = (j: Job): Role => (j === "owner" ? "owner" : j === "master" || j === "smm" ? "staff" : "manager");
const BIZ: { v: Biz[]; label: string }[] = [{ v: ["polar"], label: "Polar" }, { v: ["homestory"], label: "HomeStory" }, { v: ["polar", "homestory"], label: "Оба" }];
const FLAG_LABEL: Record<keyof Flags, string> = { finance: "Видит деньги", health: "Медицинские данные", export: "Выгрузка данных", approve: "Может утверждать" };
const bizLabel = (b: Biz[]) => (b.length >= 2 ? "Polar и HomeStory" : b[0] === "polar" ? "Polar" : "HomeStory");

const EMPTY = { name: "", job: "manager" as Job, biz: ["polar", "homestory"] as Biz[], more: false, role: "" as Role | "", email: "", flags: { finance: false, health: false, export: false, approve: false } as Flags, limit: "" };

export function People({ people, meId }: { people: Person[]; meId: string }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [f, setF] = useState(EMPTY);
  const [adding, setAdding] = useState(people.length <= 1);
  const [invite, setInvite] = useState<{ who: string; text: string } | null>(null);
  const [close, setClose] = useState<Person | null>(null);
  const [reset, setReset] = useState<Person | null>(null);

  const patch = (p: Person, body: Record<string, unknown>, ok: string) => run(async () => {
    try {
      const r = await api<{ invite: string | null; handedOver: number }>(`/api/team/${p.id}`, { method: "PATCH", body });
      if (r.invite) setInvite({ who: p.name, text: r.invite });
      else toast.ok(body.active === false && r.handedOver ? `${ok}. Открытые задачи (${r.handedOver}) переданы вам` : ok);
      router.refresh();
    } catch (x) { toast.error(x, "Не удалось изменить сотрудника"); }
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      try {
        const r = await api<{ invite: string }>("/api/team", { method: "POST", body: {
          name: f.name, job: f.job, businesses: f.biz,
          ...(f.more ? { role: f.role || undefined, email: f.email || undefined, flags: f.flags, approveLimitEur: f.limit ? Number(f.limit.replace(",", ".")) : null } : {}),
        } });
        setInvite({ who: f.name, text: r.invite });
        setF(EMPTY); router.refresh();
      } catch (x) { toast.error(x, "Не удалось добавить человека"); }
    });
  };

  return (
    <div className="space-y-5">
      {!adding ? (
        <button type="button" className="btn-primary min-h-[44px] w-full sm:w-auto" onClick={() => setAdding(true)}>+ Добавить человека</button>
      ) : (
        <form onSubmit={submit} className="card space-y-4 p-4" aria-label="Добавить человека">
          <h2 className="text-base font-semibold">Добавить человека</h2>
          <label className="block"><span className="label">Имя</span><input autoFocus required maxLength={80} className="input w-full" placeholder="Анна Берзиня" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <fieldset>
            <legend className="label">Должность</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {JOBS.map((j) => (
                <button key={j.v} type="button" aria-pressed={f.job === j.v} onClick={() => setF({ ...f, job: j.v })} title={j.hint}
                  className={clsx("min-h-[44px] rounded-xl border px-2 text-sm font-semibold", f.job === j.v ? "border-primary bg-primary/10 text-ink" : "border-line bg-white text-muted hover:text-ink")}>{j.label}</button>
              ))}
            </div>
            <p className="mt-1 text-xs text-muted">{JOBS.find((j) => j.v === f.job)?.hint}. Права: {ROLE[f.more && f.role ? f.role : roleForJob(f.job)]}.</p>
          </fieldset>
          <fieldset>
            <legend className="label">Бизнес</legend>
            <div className="grid grid-cols-3 gap-2">
              {BIZ.map((b) => {
                const on = b.v.length === f.biz.length && b.v.every((x) => f.biz.includes(x));
                return <button key={b.label} type="button" aria-pressed={on} onClick={() => setF({ ...f, biz: b.v })} className={clsx("min-h-[44px] rounded-xl border px-2 text-sm font-semibold", on ? "border-primary bg-primary/10 text-ink" : "border-line bg-white text-muted hover:text-ink")}>{b.label}</button>;
              })}
            </div>
          </fieldset>
          <button type="button" className="text-sm font-semibold text-primary hover:underline" aria-expanded={f.more} onClick={() => setF({ ...f, more: !f.more })}>{f.more ? "Скрыть подробности" : "Подробнее: права, флаги, лимит, e-mail"}</button>
          {f.more && (
            <div className="grid gap-3 rounded-xl bg-stone p-3 sm:grid-cols-2">
              <label className="block"><span className="label">Роль прав</span>
                <select className="input w-full" value={f.role || roleForJob(f.job)} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{(Object.keys(ROLE) as Role[]).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select></label>
              <label className="block"><span className="label">Логин (e-mail), необязательно</span><input type="email" className="input w-full" placeholder="создадим из имени" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
              <fieldset className="sm:col-span-2"><legend className="label">Флаги</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-2">{(Object.keys(FLAG_LABEL) as (keyof Flags)[]).map((k) => (
                  <label key={k} className="inline-flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={f.flags[k]} onChange={(e) => setF({ ...f, flags: { ...f.flags, [k]: e.target.checked } })} />{FLAG_LABEL[k]}</label>
                ))}</div>
              </fieldset>
              {f.flags.approve && <label className="block"><span className="label">Лимит утверждения, €</span><input inputMode="decimal" className="input w-full" placeholder="без лимита" value={f.limit} onChange={(e) => setF({ ...f, limit: e.target.value })} /></label>}
            </div>
          )}
          <div className="flex gap-2">
            <button className="btn-primary min-h-[48px] flex-1 sm:flex-none" disabled={busy || !f.name.trim()}>{busy ? "…" : "Добавить и получить приглашение"}</button>
            {people.length > 1 && <button type="button" className="btn-quiet min-h-[48px]" onClick={() => setAdding(false)}>Отмена</button>}
          </div>
        </form>
      )}

      <ul className="card divide-y divide-line">
        {people.map((p) => (
          <li key={p.id} className={clsx("flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3", !p.active && "bg-stone/60")}>
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <Avatar name={p.name || p.email} size={36} />
              <div className="min-w-0">
                <div className="text-sm font-semibold">{p.name}{p.id === meId && <span className="ml-2 text-xs font-normal text-muted">это вы</span>}{!p.active && <span className="ml-2 text-xs font-normal text-bad">доступ закрыт</span>}</div>
                <div className="text-xs text-muted">{[JOB_LABEL[p.job] ?? p.job, bizLabel(p.businesses), p.telegramLinked ? "Telegram ✓" : "без Telegram"].join(" · ")}</div>
                <div className="break-all text-xs text-muted">{p.email}</div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label={`Должность: ${p.name}`} className="input w-auto" value={p.job} disabled={busy || !p.active} onChange={(e) => patch(p, { job: e.target.value }, "Должность изменена")}>
                {JOBS.map((j) => <option key={j.v} value={j.v}>{j.label}</option>)}
              </select>
              <select aria-label={`Права: ${p.name}`} className="input w-auto" value={p.role} disabled={busy || !p.active} onChange={(e) => patch(p, { role: e.target.value }, "Права изменены")}>
                {(Object.keys(ROLE) as Role[]).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}
              </select>
              <button type="button" className="btn-quiet min-h-[44px] text-xs font-semibold text-primary" disabled={busy} onClick={() => setReset(p)}>Новое приглашение</button>
              {p.id !== meId && <button type="button" className="btn-quiet min-h-[44px] text-xs font-semibold text-bad" disabled={busy} onClick={() => (p.active ? setClose(p) : patch(p, { active: true }, "Доступ возвращён"))}>{p.active ? "Деактивировать" : "Вернуть доступ"}</button>}
            </div>
          </li>
        ))}
      </ul>

      <ConfirmDialog open={!!close} onClose={() => setClose(null)} busy={busy} danger title={`Деактивировать: ${close?.name ?? ""}?`}
        description={`Человек не сможет войти. ${close?.openTasks ? `Открытые задачи (${close.openTasks}) перейдут к вам с меткой «от ${close.name}».` : "Открытых задач нет."} Доступ можно вернуть.`}
        confirmLabel="Деактивировать" onConfirm={async () => { const p = close!; await patch(p, { active: false }, "Доступ закрыт"); setClose(null); }} />
      <ConfirmDialog open={!!reset} onClose={() => setReset(null)} busy={busy} title={`Новое приглашение для ${reset?.name ?? ""}?`} description="Старый пароль перестанет работать. Мы создадим новый временный и текст приглашения."
        confirmLabel="Создать" onConfirm={async () => { const p = reset!; await patch(p, { resetPassword: true }, ""); setReset(null); }} />
      <Dialog open={!!invite} onClose={() => setInvite(null)} title={`Приглашение: ${invite?.who ?? ""}`} persistent
        description="Отправьте этот текст человеку. Пароль показан один раз: после входа он сменит его в Профиле."
        footer={<>
          <a className="btn-ghost min-h-[44px]" href={`https://wa.me/?text=${encodeURIComponent(invite?.text ?? "")}`} target="_blank" rel="noreferrer">WhatsApp</a>
          <a className="btn-ghost min-h-[44px]" href={`https://t.me/share/url?url=${encodeURIComponent((invite?.text ?? "").split("\n")[1]?.replace("Вход: ", "") ?? "")}&text=${encodeURIComponent(invite?.text ?? "")}`} target="_blank" rel="noreferrer">Telegram</a>
          <button className="btn-ghost min-h-[44px]" onClick={async () => toast.show({ text: (await copyText(invite?.text ?? "")) ? "Приглашение скопировано" : "Не удалось скопировать: выделите текст", tone: "ok" })}>Копировать</button>
          <button className="btn-primary min-h-[44px]" onClick={() => setInvite(null)}>Готово</button>
        </>}>
        {invite && <pre className="num select-all whitespace-pre-wrap rounded-xl bg-stone p-3 text-sm">{invite.text}</pre>}
      </Dialog>
    </div>
  );
}
