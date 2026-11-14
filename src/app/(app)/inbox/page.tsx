import { InboxView } from "@/components/inbox/view";
export const dynamic = "force-dynamic";
export default async function Inbox({ searchParams }: { searchParams: Promise<{ view?: string; ch?: string }> }) {
  return <InboxView sp={await searchParams} />;
}
