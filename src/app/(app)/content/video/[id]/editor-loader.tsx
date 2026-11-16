"use client";
import dynamic from "next/dynamic";
import type { EditorProps } from "./editor-types";

/** The editor (canvas engine, panels) is loaded only on this page and only in the browser: the rest of the panel pays nothing. */
const Editor = dynamic(() => import("./editor").then((m) => m.Editor), {
  ssr: false,
  loading: () => <div role="status" aria-busy="true" className="card p-8 text-center text-sm text-muted">Открываю редактор…</div>,
});

export function EditorLoader(props: EditorProps) { return <Editor {...props} />; }
