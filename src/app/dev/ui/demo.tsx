"use client";
import { useState } from "react";
import { Icon, PageHeader, Pill } from "@/components/ui";
import { Sheet } from "@/components/ui/sheet";
import { InlineEdit } from "@/components/ui/inline-edit";
import { PropertyList, PropertyRow } from "@/components/ui/property";
import { StatusPill, STATUS_TONES, type StatusTone } from "@/components/ui/status-pill";
import { StatusMenu } from "@/components/ui/status-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { SectionTabs } from "@/components/ui/section-tabs";
import { KbdHelp } from "@/components/ui/kbd-help";
import { useToast } from "@/components/ui/toast";
import { ComingSoon } from "@/components/ui/coming-soon";
import { Core } from "./core";

const TONE_LABEL: Record<StatusTone, string> = { neutral: "Новая", progress: "В работе", waiting: "Ждёт", done: "Готово", problem: "Проблема", muted: "Отменена" };
const STATUSES = STATUS_TONES.map((t) => ({ value: t, label: TONE_LABEL[t], tone: t }));
const USERS = [{ value: "a", label: "Анна Берзиня" }, { value: "g", label: "Глеб Протко" }, { value: "i", label: "Илзе Калныня" }];
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));

export function Demo() {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);
  const [title, setTitle] = useState("Позвонить Беловой");
  const [status, setStatus] = useState<StatusTone>("progress");
  const [assignee, setAssignee] = useState<string | null>("a");
  const [watchers, setWatchers] = useState<string[]>(["g"]);
  const [due, setDue] = useState<string | null>("2026-11-19T13:00:00.000Z");
  const [day, setDay] = useState<string | null>(null);
  const [price, setPrice] = useState<number | null>(92000);
  const [tags, setTags] = useState<string[]>(["монтаж"]);
  const [urgent, setUrgent] = useState(false);
  const rows = ["Позвонить Беловой", "Заказ №1043: замер", "Счёт Ilze"];
  return (
    <div className="mx-auto max-w-4xl space-y-10 px-4 py-8">
      <PageHeader title="UI-кит" sub="Только для разработки: /dev/ui. Каждый компонент проверяется с клавиатуры и на 390 px." />
      <Core />
      <section aria-labelledby="s-status" className="space-y-3">
        <h2 id="s-status" className="h2">StatusPill: 6 тонов и меню статусов</h2>
        <div className="flex flex-wrap items-center gap-2">{STATUS_TONES.map((t) => <StatusPill key={t} tone={t}>{TONE_LABEL[t]}</StatusPill>)}</div>
        <div className="flex items-center gap-3"><span className="sub">Меню (клавиши 1–6):</span>
          <StatusMenu value={status} options={STATUSES} onSelect={async (v) => { await wait(); setStatus(v as StatusTone); }} />
        </div>
        <div className="flex flex-wrap gap-2"><Pill tone="ok">ok</Pill><Pill tone="warn">warn</Pill><Pill tone="bad">bad</Pill><span className="chip bg-ai-soft text-ai"><Icon name="spark" className="h-3 w-3" />ИИ</span>
          <span className="chip bg-risk-low/10 text-risk-low">риск: низкий</span><span className="chip bg-risk-mid/10 text-risk-mid">средний</span><span className="chip bg-risk-high/10 text-risk-high">высокий</span></div>
      </section>

      <section aria-labelledby="s-inline" className="space-y-3">
        <h2 id="s-inline" className="h2">InlineEdit</h2>
        <p className="sub">Клик, Enter или уход из поля сохраняет, Esc отменяет. Слово «ошибка» вызывает ошибку сохранения.</p>
        <div className="card max-w-md p-4 text-entity font-semibold">
          <InlineEdit label="Название задачи" value={title} required onSave={async (v) => { await wait(); if (/ошибка/i.test(v)) throw new Error("Сервер не принял название. Попробуйте ещё раз"); setTitle(v); }} />
        </div>
      </section>

      <section aria-labelledby="s-prop" className="space-y-3">
        <h2 id="s-prop" className="h2">PropertyList / PropertyRow</h2>
        <div className="card max-w-md p-4">
          <PropertyList title="Свойства">
            <PropertyRow label="Статус" kind="select" value={status} options={STATUSES} onSave={(v) => setStatus((v ?? "neutral") as StatusTone)} />
            <PropertyRow label="Исполнитель" kind="user" value={assignee} options={USERS} clearable onSave={(v) => setAssignee(v)} />
            <PropertyRow label="Наблюдатели" kind="users" value={watchers} options={USERS} onSave={(v) => setWatchers(v)} />
            <PropertyRow label="Срок" kind="datetime" value={due} onSave={(v) => setDue(v)} />
            <PropertyRow label="Дата замера" kind="date" value={day} onSave={(v) => setDay(v)} />
            <PropertyRow label="Сумма" kind="money" value={price} onSave={async (c) => { await wait(200); setPrice(c); }} />
            <PropertyRow label="Метки" kind="tags" value={tags} onSave={(v) => setTags(v)} />
            <PropertyRow label="Срочно" kind="bool" value={urgent} onSave={(v) => setUrgent(v)} />
            <PropertyRow label="Описание" value={null} onSave={() => {}} />
            <PropertyRow label="КП" kind="money" value={185000} locked lockedReason="Изменить можно через новую версию КП" onSave={() => {}} />
          </PropertyList>
        </div>
      </section>

      <section aria-labelledby="s-sheet" className="space-y-3">
        <h2 id="s-sheet" className="h2">Sheet (панель 720 px, немодальная)</h2>
        <p className="sub">Esc закрывает, J и K листают, фокус возвращается на кнопку. Список слева остаётся живым.</p>
        <ul className="card max-w-md divide-y divide-line">
          {rows.map((r, k) => <li key={r}><button className="row-link min-h-[44px] w-full text-left" onClick={() => { setI(k); setOpen(true); }}>{r}</button></li>)}
        </ul>
        <Sheet open={open} onClose={() => setOpen(false)} title={rows[i]} meta={<StatusPill tone="progress">В работе</StatusPill>} expandHref="/dev/ui"
          onPrev={i > 0 ? () => setI(i - 1) : undefined} onNext={i < rows.length - 1 ? () => setI(i + 1) : undefined}
          footer={<><button className="btn-ghost" onClick={() => setOpen(false)}>Закрыть</button><button className="btn-primary" onClick={() => toast.undo("Задача выполнена", async () => { await wait(200); })}>Готово</button></>}>
          <PropertyList title="Свойства">
            <PropertyRow label="Исполнитель" kind="user" value={assignee} options={USERS} onSave={(v) => setAssignee(v)} />
            <PropertyRow label="Срок" kind="datetime" value={due} onSave={(v) => setDue(v)} />
          </PropertyList>
          <p className="sub mt-6">Здесь будут «Что дальше», файлы и активность (волна 1).</p>
        </Sheet>
      </section>

      <section aria-labelledby="s-toast" className="space-y-3">
        <h2 id="s-toast" className="h2">Toast с «Отменить»</h2>
        <div className="flex flex-wrap gap-2">
          <button className="btn-ghost" onClick={() => toast.undo("6 задач перенесены на пт", async () => { await wait(200); })}>Сделано · Отменить</button>
          <button className="btn-ghost" onClick={() => toast.ok("Сохранено")}>Успех</button>
          <button className="btn-ghost" onClick={() => toast.error(new Error("Не удалось отправить. Проверьте связь"))}>Ошибка</button>
        </div>
      </section>

      <section aria-labelledby="s-empty" className="space-y-3">
        <h2 id="s-empty" className="h2">EmptyState (5 типов)</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <EmptyState type="first" title="Задач пока нет" text="Они появятся сами, когда клиент напишет или заказ сменит этап" action={<button className="btn-primary">Создать задачу</button>} link={<a className="text-primary hover:underline" href="/settings#rules">Какие задачи создаются сами</a>} />
          <EmptyState type="filtered" text="Попробуйте убрать часть фильтров" action={<button className="btn-ghost">Сбросить фильтры</button>} />
          <EmptyState type="done" text="Завтра: 3 задачи" action={<button className="btn-ghost">Посмотреть завтра</button>} />
          <EmptyState type="error" text="Проверьте связь и повторите" action={<button className="btn-ghost">Повторить</button>} />
        </div>
        <EmptyState type="loading" />
      </section>

      <section aria-labelledby="s-tabs" className="space-y-3">
        <h2 id="s-tabs" className="h2">SectionTabs</h2>
        <SectionTabs tabs={[{ href: "/dev/ui", label: "Люди" }, { href: "/dev/ui#2", label: "Сделки", count: 4 }, { href: "/dev/ui#3", label: "Сегменты" }]} active="/dev/ui" />
      </section>

      <section aria-labelledby="s-tok" className="space-y-3">
        <h2 id="s-tok" className="h2">Токены</h2>
        <div className="flex flex-wrap gap-2 text-caption">
          {[["surface", "bg-surface"], ["raised", "bg-surface-raised border border-line"], ["sunken", "bg-surface-sunken"], ["ai-soft", "bg-ai-soft"], ["ai", "bg-ai text-white"], ["overlay", "bg-overlay"]].map(([n, c]) => <span key={n} className={`rounded-chip px-3 py-2 ${c}`}>{n}</span>)}
        </div>
        <div className="flex flex-wrap gap-4"><span className="rounded-field bg-white p-3 shadow-pop">pop</span><span className="rounded-panel bg-white p-3 shadow-sheet">sheet</span></div>
      </section>

      <section aria-labelledby="s-soon"><h2 id="s-soon" className="h2 mb-3">Заглушка раздела</h2>
        <div className="border-l-2 border-line pl-4"><ComingSoon title="Раздел" wave={2} icon="decide" lead="Что здесь будет." points={["Первый пункт", "Второй пункт"]} /></div>
      </section>
      <KbdHelp />
    </div>
  );
}
