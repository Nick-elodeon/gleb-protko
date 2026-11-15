"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "./dialog";

type Key = { keys: string[]; text: string; soon?: boolean };
const GROUPS: { title: string; items: Key[] }[] = [
  { title: "Везде", items: [
    { keys: ["⌘", "K"], text: "Поиск и быстрые действия" },
    { keys: ["C"], text: "Создать: задачу, клиента, заказ…" },
    { keys: ["?"], text: "Эта справка" },
    { keys: ["⌘", "1/2/3"], text: "Бизнес: Все · Polar · HomeStory" },
    { keys: ["G", "T"], text: "Перейти в Задачи" },
    { keys: ["G", "D"], text: "Перейти в Решения" },
    { keys: ["G", "I"], text: "Перейти в Переписку" },
  ] },
  { title: "Панель и списки", items: [
    { keys: ["Esc"], text: "Закрыть панель, отменить правку" },
    { keys: ["J", "K"], text: "Следующий и предыдущий элемент в панели" },
    { keys: ["Enter"], text: "Сохранить поле на месте" },
    { keys: ["/"], text: "Поиск в списке", soon: true },
    { keys: ["Enter"], text: "Открыть выбранную строку", soon: true },
    { keys: ["X"], text: "Выбрать строку", soon: true },
  ] },
  { title: "Карточка", items: [
    { keys: ["E"], text: "Изменить заголовок", soon: true },
    { keys: ["S"], text: "Статус", soon: true },
    { keys: ["A"], text: "Исполнитель", soon: true },
    { keys: ["D"], text: "Срок", soon: true },
    { keys: ["⌘", "↵"], text: "Отправить комментарий", soon: true },
  ] },
];

/** Клавиша `G`, затем буква: куда идём. Чистая функция для проверки. */
export const GO_KEYS: Record<string, string> = { t: "/tasks", d: "/decisions", i: "/inbox" };

/** `?` открывает лист горячих клавиш; `G` и `T/D/I` — переходы. Монтируется один раз в layout. */
export function KbdHelp() {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const g = useRef<number>(0);
  const onKey = useCallback((e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable=true]")) return;
    if (document.querySelector("[data-modal-layer]") && !open) return;
    const k = e.key.toLowerCase();
    if (e.key === "?") { e.preventDefault(); setOpen((v) => !v); return; }
    if (k === "g") { g.current = Date.now(); return; }
    if (g.current && Date.now() - g.current < 1200 && GO_KEYS[k]) { g.current = 0; e.preventDefault(); router.push(GO_KEYS[k]); }
  }, [open, router]);
  useEffect(() => { window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [onKey]);
  return (
    <Dialog open={open} onClose={() => setOpen(false)} title="Горячие клавиши" description="Работают, когда курсор не в поле ввода." size="md">
      <div className="space-y-5 pb-2">
        {GROUPS.map((gr) => (
          <section key={gr.title}>
            <h3 className="mb-1 text-label font-semibold uppercase tracking-wide text-muted">{gr.title}</h3>
            <ul className="divide-y divide-line/60">
              {gr.items.map((it) => (
                <li key={it.text} className="flex min-h-[36px] items-center gap-3 py-1 text-sm">
                  <span className={it.soon ? "flex-1 text-muted" : "flex-1"}>{it.text}{it.soon && <span className="ml-2 text-xs">· появится в волне 1</span>}</span>
                  <span className="flex gap-1">{it.keys.map((k) => <span key={k} className="kbd">{k}</span>)}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
