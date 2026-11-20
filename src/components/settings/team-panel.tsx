"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api as request } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { useSubmit, useClientKey } from "@/components/crm/use-submit";
import { copyText } from "@/components/inbox/thread";

type Role = "owner" | "manager" | "staff" | "viewer";
export type TeamUser = { id: string; email: string; name: string; role: Role; active: boolean };
const ROLE: Record<Role, string> = { owner: "Владелец", manager: "Менеджер", staff: "Сотрудник (только свои задачи)", viewer: "Только просмотр" };

export function TeamPanel({ users, meId }: { users: TeamUser[]; meId: string }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const key = useClientKey();
  const [f, setF] = useState({ email: "", name: "", role: "manager" as Role });
  const [reset, setReset] = useState<TeamUser | null>(null);
  const [close, setClose] = useState<TeamUser | null>(null);
  const [pw, setPw] = useState<{ who: string; login: string; password: string } | null>(null);
  const patch = (u: TeamUser, body: Record<string, unknown>, ok: string) => run(async () => {
    try {
      const r = await request<{ tempPassword: string | null }>(`/api/team/${u.id}`, { method: "PATCH", body });
      if (r?.tempPassword) setPw({ who: u.name, login: u.email, password: r.tempPassword }); else toast.ok(ok);
      router.refresh();
    } catch (x) { toast.error(x, "Не удалось изменить сотрудника"); }
  });
  return (
    <div className="space-y-5">
      <ul className="card divide-y divide-line">
        {users.map((u) => (
          <li key={u.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3 sm:gap-y-1 sm:py-2.5">
            <div className="min-w-0 sm:flex-1"><div className="text-sm font-semibold">{u.name}{u.id === meId && <span className="ml-2 text-xs font-normal text-muted">это вы</span>}{!u.active && <span className="ml-2 text-xs font-normal text-bad-text">доступ закрыт</span>}</div><div className="break-all text-xs text-muted sm:truncate">{u.email}</div></div>
            <div className="flex flex-wrap items-center gap-2">
            <select aria-label={`Роль: ${u.name}`} className="input w-auto" value={u.role} disabled={busy} onChange={(e) => patch(u, { role: e.target.value }, "Роль изменена")}>{(Object.keys(ROLE) as Role[]).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select>
            <button type="button" className="btn-quiet min-h-[44px] text-xs font-semibold text-primary" disabled={busy} onClick={() => setReset(u)}>Сбросить пароль</button>
            {u.id !== meId && <button type="button" className="btn-quiet min-h-[44px] text-xs font-semibold text-bad-text" disabled={busy} onClick={() => (u.active ? setClose(u) : patch(u, { active: true }, "Доступ возвращён"))}>{u.active ? "Закрыть доступ" : "Вернуть доступ"}</button>}
            </div>
          </li>
        ))}
      </ul>
      <form className="card grid gap-3 p-4 sm:grid-cols-[1fr_1fr_160px_auto] sm:items-end" onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          try {
            const r = await request<{ tempPassword: string }>("/api/team", { method: "POST", body: f });
            if (r) setPw({ who: f.name, login: f.email.trim().toLowerCase(), password: r.tempPassword });
            setF({ email: "", name: "", role: "manager" }); key.renew(); router.refresh();
          } catch (x) { toast.error(x, "Не удалось добавить сотрудника"); }
        });
      }}>
        <label><span className="label">Имя</span><input required className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label><span className="label">Логин (почта)</span><input required type="email" className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        <label><span className="label">Роль</span><select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{(Object.keys(ROLE) as Role[]).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select></label>
        <button className="btn-primary min-h-[44px]" disabled={busy}>{busy ? "…" : "Добавить"}</button>
      </form>
      <ConfirmDialog open={!!reset} onClose={() => setReset(null)} busy={busy} danger title={`Сбросить пароль: ${reset?.name ?? ""}?`} description="Старый пароль перестанет работать, будет создан новый временный."
        confirmLabel="Сбросить пароль" onConfirm={async () => { const u = reset!; await patch(u, { resetPassword: true }, ""); setReset(null); }} />
      <ConfirmDialog open={!!close} onClose={() => setClose(null)} busy={busy} danger title={`Закрыть доступ: ${close?.name ?? ""}?`} description="Сотрудник не сможет войти. Его данные останутся, доступ можно вернуть."
        confirmLabel="Закрыть доступ" onConfirm={async () => { const u = close!; await patch(u, { active: false }, "Доступ закрыт"); setClose(null); }} />
      <Dialog open={!!pw} onClose={() => setPw(null)} title="Временный пароль" persistent
        description="Пароль показан один раз. Передайте его сотруднику: после входа он сменит пароль в Настройках → «Мой пароль»."
        footer={<><button className="btn-ghost min-h-[44px]" onClick={async () => { toast.show({ text: (await copyText(`Логин: ${pw?.login}\nПароль: ${pw?.password}`)) ? "Скопировано" : "Не удалось скопировать", tone: "ok" }); }}>Копировать</button><button className="btn-primary min-h-[44px]" onClick={() => setPw(null)}>Готово</button></>}>
        {pw && <dl className="space-y-2 text-sm"><div><dt className="text-muted">Сотрудник</dt><dd className="font-semibold">{pw.who}</dd></div><div><dt className="text-muted">Логин</dt><dd className="num font-semibold">{pw.login}</dd></div><div><dt className="text-muted">Пароль</dt><dd className="num select-all text-lg font-semibold">{pw.password}</dd></div></dl>}
      </Dialog>
    </div>
  );
}
