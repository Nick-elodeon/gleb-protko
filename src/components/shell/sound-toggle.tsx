"use client";
import { useEffect, useState } from "react";
import { t } from "@/i18n";
import { playChime, setSoundMuted, soundMuted, SOUND_EVENT } from "./sound-pref";

/** «Звук» on/off for new messages (this browser). Put it in the header of the inbox or next to the notification settings. */
export function SoundToggle({ className }: { className?: string }) {
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    setMuted(soundMuted());
    const f = () => setMuted(soundMuted());
    window.addEventListener(SOUND_EVENT, f);
    return () => window.removeEventListener(SOUND_EVENT, f);
  }, []);
  return (
    <button type="button" aria-pressed={!muted} className={className ?? "btn-ghost min-h-[44px] text-small font-semibold"}
      onClick={() => { const next = !muted; setSoundMuted(next); setMuted(next); if (!next) playChime(); }}>
      {muted ? t("push.sound.off") : t("push.sound.on")}
    </button>
  );
}
