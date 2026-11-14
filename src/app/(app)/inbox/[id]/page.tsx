import { InboxView } from "@/components/inbox/view";
export const dynamic = "force-dynamic";
export default async function Conversation({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ view?: string; ch?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  return <InboxView selectedId={id} sp={sp} />;
}
