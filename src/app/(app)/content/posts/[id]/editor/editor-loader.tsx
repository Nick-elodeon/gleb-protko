"use client";
import dynamic from "next/dynamic";

/** The editor is heavy: it loads only when this page opens (the post page and the studio stay light). */
const LayerEditor = dynamic(() => import("./layer-editor").then((m) => m.LayerEditor), { ssr: false, loading: () => <div className="card p-6 text-sm text-muted" role="status">Открываю редактор…</div> });
export function EditorLoader({ postId }: { postId: string }) { return <LayerEditor postId={postId} />; }
