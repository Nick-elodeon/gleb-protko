import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { NOT_FOUND_COPY } from "@/components/shell/error-view";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg items-center px-4 py-10">
      <EmptyState kind="first" title={NOT_FOUND_COPY.title} text={NOT_FOUND_COPY.text} className="w-full"
        action={<Link href="/" className="btn-primary min-h-[44px] focus-visible:ring-2 focus-visible:ring-ink">{NOT_FOUND_COPY.home}</Link>}
        link={<Link href="/more" className="link">{NOT_FOUND_COPY.all}</Link>} />
    </main>
  );
}
