"use client";
import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { BizChip, BizDot } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import type { Business } from "@/lib/db/schema";

type Value = "all" | Business;
const LABEL: Record<Value, string> = { polar: "Polar", homestory: "HomeStory", all: "Оба бизнеса" };

/**
 * Переключатель бизнеса раздела «Маркетинг» (12-ux-screens §1.2): `[Polar] [HomeStory] [Оба]`, высота 44 px.
 * Сегменты приходят с сервера (`marketingScope().options`): «Оба» только у владельца, у пользователя одного бизнеса — статичная плашка.
 * Выбор пишется в URL (`?biz=`, ссылкой можно поделиться) и в cookie `gp_scope` (тот же `POST /api/scope`, что у шапки). Права не здесь: сервер
 * заново пересекает значение с бизнесами пользователя.
 */
export function BusinessSwitch({ scope, options, single }: { scope: Value; options: Value[]; single?: Business }) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const toast = useToast();
  const [pending, setPending] = useState<Value | null>(null);
  if (options.length < 2) return single ? <div className="mb-4"><BizChip biz={single} /></div> : null;
  async function pick(v: Value) {
    if (v === scope || pending) return;
    setPending(v);
    try {
      await api("/api/scope", { method: "POST", body: { scope: v } });
      const q = new URLSearchParams(sp.toString());
      q.set("biz", v);
      router.replace(`${path}?${q.toString()}`);
      router.refresh();
    } catch (e) { toast.error(e); } finally { setPending(null); }
  }
  return (
    <div role="radiogroup" aria-label="Бизнес" className="sticky top-0 z-sticky -mx-4 mb-4 bg-surface/95 px-4 py-2 backdrop-blur md:-mx-8 md:px-8">
      <div className="flex rounded-[12px] bg-stone-2 p-0.5">
        {options.map((v) => (
          <button key={v} type="button" role="radio" aria-checked={scope === v} onClick={() => pick(v)}
            className={clsx("flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] px-3 text-sm font-semibold transition-colors",
              scope === v ? "bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-muted hover:text-ink", pending === v && "opacity-60")}>
            {v !== "all" && <BizDot biz={v} />}{LABEL[v]}
          </button>
        ))}
      </div>
    </div>
  );
}
