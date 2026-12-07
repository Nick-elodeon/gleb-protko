"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/i18n";
import { Icon } from "@/components/ui";
import { PoolUploader } from "@/components/marketing/pool-uploader";

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * Reserve intake on /content/pool: the business is chosen (required) unless the scope has one; the list refreshes after a file lands.
 * Files can be dropped anywhere on the page (SA: whole-page drop with the «Отпустите» veil); the veil follows the cursor depth so it does not flicker over children.
 */
export function PoolUploadPanel({ businesses, initial }: { businesses: ("polar" | "homestory")[]; initial: "polar" | "homestory" | null }) {
  const router = useRouter();
  const [biz, setBiz] = useState<"polar" | "homestory" | null>(initial);
  const [dragging, setDragging] = useState(false);
  const [incoming, setIncoming] = useState<{ seq: number; files: File[] } | null>(null);
  const depth = useRef(0), seq = useRef(0);
  useEffect(() => {
    const enter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth.current += 1; setDragging(true); };
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const leave = (e: DragEvent) => { if (!hasFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDragging(false); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth.current = 0; setDragging(false);
      if ((e.target as HTMLElement | null)?.closest?.("[data-pool-drop]")) return; // the upload zone took it itself
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) setIncoming({ seq: ++seq.current, files });
    };
    window.addEventListener("dragenter", enter); window.addEventListener("dragover", over); window.addEventListener("dragleave", leave); window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragenter", enter); window.removeEventListener("dragover", over); window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop); };
  }, []);
  return (
    <div className="card mb-4 p-4">
      <div data-pool-drop>
        <PoolUploader business={biz} businesses={businesses} onBusiness={setBiz} onUploaded={() => router.refresh()} compact incoming={incoming} />
      </div>
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-dialog flex flex-col items-center justify-center gap-2 border-4 border-dashed border-primary bg-primary/10 text-primary backdrop-blur-[1px]" aria-hidden="true" data-testid="pool-drop-veil">
          <Icon name="upload" className="h-10 w-10" />
          <strong className="text-lg">{t("content.poolView.otpustiteFayly")}</strong>
          <span className="text-sm">{biz ? t("content.poolView.zagruzimV", { biz: biz === "homestory" ? "HomeStory" : "Polar" }) : t("content.poolView.snachalaVyberiteBiznes")}</span>
        </div>
      )}
    </div>
  );
}
