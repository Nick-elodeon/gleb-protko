import { notFound } from "next/navigation";
import { InboxView } from "@/components/inbox/view";
import { isUuid } from "@/lib/http";
export const dynamic = "force-dynamic";
export default async function Conversation({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ view?: string; ch?: string; n?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  if (!isUuid(id)) notFound();
  return <InboxView selectedId={id} sp={sp} />;
}
