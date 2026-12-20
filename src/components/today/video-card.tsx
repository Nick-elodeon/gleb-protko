import Link from "next/link";
import { Icon } from "@/components/ui";
import { t } from "@/i18n";

/** «Видео» на «Сегодня»: ключевая функция не прячется — крупная карточка-ссылка на экран, где бросают видео и получают ролик. */
export function VideoHomeCard({ quiet = false }: { quiet?: boolean } = {}) {
  return (
    <Link href="/content/video" data-testid="home-video" className="card flex min-h-[72px] items-center gap-4 border-primary/40 bg-primary/5 p-4 transition-colors hover:bg-primary/10">
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-white"><Icon name="reel" className="h-6 w-6" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-h font-semibold text-ink">{t("video.home.title")}</span>
        <span className="block text-body text-muted">{t("video.home.text")}</span>
      </span>
      <span className={`${quiet ? "btn-ghost" : "btn-primary"} shrink-0`}>{t("video.home.open")}</span>
    </Link>
  );
}
