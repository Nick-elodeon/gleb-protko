"use client";
import dynamic from "next/dynamic";
import type { EditorProps } from "./editor-types";
import { t } from "@/i18n";

/** The editor (canvas engine, panels) is loaded only on this page and only in the browser: the rest of the panel pays nothing. */
const Editor = dynamic(() => import("./editor").then((m) => m.Editor), {
  ssr: false,
  // the editor is a full-viewport screen: its loading state covers the panel the same way (no jump from the page layout)
  loading: () => <div role="status" aria-busy="true" className="fixed inset-0 z-[45] grid place-items-center bg-surface text-sm text-muted">{t("montage.ed.opening")}</div>,
});

export function EditorLoader(props: EditorProps) { return <Editor {...props} />; }
