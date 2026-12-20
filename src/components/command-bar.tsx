"use client";
import { useRef, useState } from "react";
import { Icon } from "@/components/ui";
import { MicButton, useVoiceEnabled } from "@/components/ui/mic-button";

type SR = { lang: string; interimResults: boolean; onresult: (e: { results: { 0: { transcript: string } }[] }) => void; onend: () => void; start: () => void; stop: () => void };

/** «Джарвис» в вебе: текст или голос (Web Speech API в браузере). */
export function CommandBar() {
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const rec = useRef<SR | null>(null);
  const cloud = useVoiceEnabled();

  async function ask(q: string) {
    if (!q.trim()) return;
    setBusy(true); setAnswer(null);
    const r = await fetch("/api/assistant", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: q }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    setAnswer(r.ok ? j.answer : "Не получилось ответить. Попробуйте ещё раз");
  }

  function mic() {
    const W = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
    const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!Ctor) return setAnswer("Браузер не поддерживает голосовой ввод — используйте Telegram-бот.");
    if (listening) { rec.current?.stop(); return; }
    const r = new Ctor();
    r.lang = "ru-RU"; r.interimResults = false;
    r.onresult = (e) => { const t = e.results[0][0].transcript; setText(t); ask(t); };
    r.onend = () => setListening(false);
    rec.current = r; setListening(true); r.start();
  }

  return (
    <div className="card p-2">
      <form onSubmit={(e) => { e.preventDefault(); ask(text); }} className="flex items-center gap-2">
        {cloud && <MicButton onText={(said) => setText((v) => (v ? `${v} ${said}` : said))} />}
        {!cloud && <button type="button" onClick={mic} aria-label="Голосовая команда"
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] ${listening ? "bg-bad text-white" : "bg-surface-sunken text-primary"}`}>
          <Icon name="mic" />
        </button>}
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Спросите ИИ: «сколько записей на неделе?»"
          className="min-w-0 flex-1 bg-transparent px-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ink" />
        <button disabled={busy} className="btn-primary px-3 py-2">{busy ? "…" : "Спросить"}</button>
      </form>
      {answer && <p className="whitespace-pre-line border-t border-line px-3 py-3 text-sm text-ink-2">{answer}</p>}
    </div>
  );
}
