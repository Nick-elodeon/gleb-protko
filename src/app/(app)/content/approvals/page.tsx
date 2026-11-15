import { redirect } from "next/navigation";

/** Post approvals live in «Решения» now (SPEC §1.3, wave 2B): approval kind `post.publish`. */
export default async function Approvals({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  const all = (await searchParams).s === "all";
  redirect(`/decisions?kind=post.publish${all ? "&tab=all" : ""}`);
}
