import { notFound } from "next/navigation";
import Link from "next/link";
import { guardNav } from "@/lib/page-guard";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { BIZ } from "@/lib/scope";
import { aiStatus } from "@/lib/ai";
import { getBrand } from "@/lib/posts";
import { getProject, getVersion, projectDefaults, stylePackFor } from "@/lib/video-editor/service";
import { HttpError } from "@/lib/auth";
import { EditorLoader } from "./editor-loader";

export const dynamic = "force-dynamic";

export default async function VideoProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await guardNav("marketing");
  if ((await loadFeatureFlags())["content.video"] !== true) notFound();
  const { id } = await params;
  let project, doc;
  try {
    project = await getProject(s, id);
    doc = (await getVersion(s, id, project.currentVersion)).doc;
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) notFound();
    throw e;
  }
  const st = await aiStatus();
  const brand = await getBrand(project.business);
  const defaults = await projectDefaults(project.business);
  const { pack } = await stylePackFor(project.business);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link href="/content/video" className="btn-quiet !px-2">← Все ролики</Link>
        <span className={`chip ${project.business === "polar" ? "bg-polar-soft text-polar" : "bg-home-soft text-home"}`}>{BIZ[project.business].short}</span>
      </div>
      <EditorLoader
        project={{
          id: project.id, title: project.title, business: project.business, businessName: BIZ[project.business].name, currentVersion: project.currentVersion,
          exportedVersion: project.exportedVersion, exportAssetId: project.exportAssetId, postId: project.postId, sourceName: project.sourceName, sourceBytes: project.sourceBytes,
          archived: project.status === "archived",
        }}
        doc={doc}
        canWrite={can(s, "content.write", { business: project.business }) && project.status !== "archived"}
        ai={{ transcription: Boolean(st.gemini?.connected), planner: Boolean(st.ready) }}
        brandStyle={{ style: defaults.style, frame: defaults.frame, label: pack.label }}
        brand={{ voice: brand.tone.slice(0, 600), rules: brand.forbiddenClaims ? [brand.forbiddenClaims.slice(0, 280)] : [] }}
      />
    </div>
  );
}
