"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/crm/forms";

export function NewTask({ scope }: { scope: "all" | "polar" | "homestory" }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [biz, setBiz] = useState(scope === "all" ? "" : scope);
  return (
    <form className="card mb-6 flex flex-wrap gap-2 p-3" onSubmit={async (e) => {
      e.preventDefault();
      await api("/api/tasks", "POST", { title, business: biz || null, dueAt: due ? new Date(due).toISOString() : null });
      setTitle(""); setDue(""); router.refresh();
    }}>
      <input required autoFocus className="input min-w-[220px] flex-1" placeholder="Что сделать, например «Перезвонить по КП»" value={title} onChange={(e) => setTitle(e.target.value)} />
      <input type="datetime-local" aria-label="Срок" className="input w-auto" value={due} onChange={(e) => setDue(e.target.value)} />
      <select aria-label="Направление" className="input w-auto" value={biz} onChange={(e) => setBiz(e.target.value as "polar")}><option value="">Общая</option><option value="polar">Polar</option><option value="homestory">HomeStory</option></select>
      <button className="btn-primary">Добавить</button>
    </form>
  );
}
