import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { EditorLoader } from "./editor-loader";

export const dynamic = "force-dynamic";

/** Slide editor of a carousel post (package C). Flag `content.editor`; `content.write` in the post's business. */
export default async function EditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  if (!(await loadFeatureFlags())["content.editor"]) notFound();
  const s = await requireSession("staff");
  const [p] = await db().select({ b: schema.posts.business, f: schema.posts.format, v: schema.posts.currentVersion }).from(schema.posts).where(eq(schema.posts.id, id));
  if (!p || p.f !== "carousel" || !can(s, "content.write", { business: p.b })) notFound();
  return (
    <div className="space-y-3">
      <h1 className="h1">Редактор слайда</h1>
      {p.v ? <EditorLoader postId={id} /> : <p className="card p-4 text-sm text-muted">У поста ещё нет слайдов: сначала соберите карусель.</p>}
    </div>
  );
}
