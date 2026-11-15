"use client";
import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { waHref } from "@/components/ui/contact-link";
import { useToast } from "@/components/ui/toast";
import { Icon } from "@/components/ui";
import { api } from "@/lib/api-client";
import { useSubmit } from "@/components/crm/use-submit";

/** «Напомнить» о долге: готовый текст, который отправляют вручную (WhatsApp с подставленным текстом или копирование). */
export function DebtReminder({ orderId, name, phone, text: initial, number }: { orderId: string; name: string; phone: string | null; text: string; number: number }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(initial);
  const toast = useToast();
  const { busy, run } = useSubmit();
  const toOutbox = () => run(async () => {
    try {
      const r = await api<{ duplicate: boolean }>("/api/finance/debt-reminder", { method: "POST", body: { orderId, text: text.trim() } });
      toast.ok(r.duplicate ? "Задача на сегодня уже есть в «К отправке»" : "Добавлено в «К отправке»");
      setOpen(false);
    } catch (x) { toast.error(x, "Не удалось создать задачу"); }
  });
  const wa = waHref(phone, text.trim());
  return (
    <>
      <button className="btn-ghost min-h-[44px] px-3 text-sm" onClick={() => { setText(initial); setOpen(true); }}>Напомнить</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Напоминание: ${name}, заказ №${number}`} description="Отправьте текст сами: из панели сообщения не уходят, пока не подключён WhatsApp."
        footer={<><button className="btn-quiet" onClick={() => setOpen(false)}>Закрыть</button>
          <button className="btn-ghost" disabled={busy || !text.trim()} onClick={toOutbox}>{busy ? "…" : "В «К отправке»"}</button>
          <button className="btn-ghost" onClick={async () => { try { await navigator.clipboard.writeText(text); toast.ok("Текст скопирован"); } catch { toast.show({ text: "Браузер не дал доступ к буферу: выделите текст и скопируйте вручную.", tone: "bad" }); } }}>Скопировать</button>
          {wa ? <a className="btn-primary" href={wa} target="_blank" rel="noopener noreferrer"><Icon name="whatsapp" className="h-4 w-4" />Открыть в WhatsApp</a> : <span className="self-center text-xs text-muted">Нет пригодного телефона</span>}</>}>
        <label className="block"><span className="label">Текст напоминания</span><textarea rows={4} className="input" value={text} onChange={(e) => setText(e.target.value)} /></label>
      </Dialog>
    </>
  );
}
