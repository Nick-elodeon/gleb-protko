import { notFound } from "next/navigation";
import Link from "next/link";
import { isPublicMediaKey } from "@/lib/files/keys";
import { guardNav } from "@/lib/page-guard";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { BIZ } from "@/lib/scope";
import { aiStatus } from "@/lib/ai";
import { getBrand } from "@/lib/posts";
import { getProject, getVersion, projectDefaults, stylePackFor } from "@/lib/video-editor/service";
import { HttpError } from "@/lib/auth";
import { materialOfAsset } from "@/lib/pool/gate";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { EditorLoader } from "./editor-loader";
import { montageReferenceEnabled } from "@/lib/video-editor/montage-reference";
import { newPlanVersion } from "@/lib/video-editor/claude-montage";
import { montageCloudAsrEnabled, polarCloudAsrAllowed } from "@/lib/video-editor/montage-asr";

export const dynamic = "force-dynamic";

export default async function VideoProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ source?: string }> }) {
  const s = await guardNav("content");
  if ((await loadFeatureFlags())["content.video"] !== true) notFound();
  const { id } = await params;
  const { source } = await searchParams;
  let project, doc;
  try {
    project = await getProject(s, id);
    doc = (await getVersion(s, id, project.currentVersion)).doc;
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) notFound();
    throw e;
  }
  // `?source=<файл>`: ролик из видео в боте. Только видео из материалов этого бизнеса, к которым у человека есть доступ.
  let sourceUrl: string | null = null;
  if (source && /^[0-9a-f-]{36}$/i.test(source)) {
    const m = await materialOfAsset(source);
    if (m && m.kind === "video" && m.business === project.business && can(s, "pool.read", { type: "material", business: m.business })) sourceUrl = `/api/pool/${source}/original`;
  }
  // The source stored with the montage (uploaded once from the device that edited it, or the draft made from materials).
  const storedSrc = (doc as { sourceAssetId?: string }).sourceAssetId;
  if (!sourceUrl && storedSrc && /^[0-9a-f-]{36}$/i.test(storedSrc)) {
    const m = await materialOfAsset(storedSrc);
    if (m && m.kind === "video" && (!m.business || m.business === project.business) && can(s, "pool.read", { type: "material", business: m.business })) sourceUrl = `/api/pool/${storedSrc}/original`;
  }
  // Opened from the list (no `?source`): a draft made from pool videos finds its file by business + size.
  if (!sourceUrl && project.sourceBytes) {
    const [m] = await db().select({ assetId: schema.assets.id }).from(schema.materialItems)
      .innerJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
      .where(and(eq(schema.materialItems.kind, "video"), eq(schema.materialItems.business, project.business), eq(schema.assets.bytes, project.sourceBytes), isNull(schema.materialItems.deletedAt), isNull(schema.assets.deletedAt)))
      .limit(1);
    if (m && can(s, "pool.read", { type: "material", business: project.business })) sourceUrl = `/api/pool/${m.assetId}/original`;
  }
  // A project made from a post: the source is the post's video on the server (same size), so the montage opens on any device.
  if (!sourceUrl && project.postId) {
    const [post] = await db().select({ src: schema.posts.sourceAssetIds, out: schema.posts.outputAssetIds, business: schema.posts.business }).from(schema.posts).where(eq(schema.posts.id, project.postId));
    const ids = [...(post?.src ?? []), ...(post?.out ?? [])].filter((x) => /^[0-9a-f-]{36}$/i.test(x));
    if (post && post.business === project.business && ids.length) {
      const vids = await db().select({ id: schema.assets.id, key: schema.assets.storageKey, bytes: schema.assets.bytes }).from(schema.assets)
        .where(and(inArray(schema.assets.id, ids), eq(schema.assets.kind, "video"), isNull(schema.assets.deletedAt)));
      const v = vids.find((a) => project.sourceBytes && a.bytes === project.sourceBytes) ?? (vids.length === 1 && !project.sourceBytes ? vids[0] : undefined);
      if (v) {
        const m = await materialOfAsset(v.id);
        if (m && m.kind === "video" && can(s, "pool.read", { type: "material", business: m.business })) sourceUrl = `/api/pool/${v.id}/original`;
        else if (isPublicMediaKey(v.key)) sourceUrl = `/api/files/${v.key}`;
      }
    }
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
        doc={!(doc as { speechLanguage?: string }).speechLanguage && project.speechLanguage ? ({ ...(doc as object), speechLanguage: project.speechLanguage } as typeof doc) : doc}
        sourceUrl={sourceUrl}
        referenceEnabled={montageReferenceEnabled(process.env, newPlanVersion())}
        cloudAsr={{ enabled: montageCloudAsrEnabled(), polarAllowed: polarCloudAsrAllowed() }}
        canWrite={can(s, "content.write", { business: project.business }) && project.status !== "archived"}
        ai={{ transcription: Boolean(st.gemini?.connected), planner: Boolean(st.ready) }}
        brandStyle={{ style: defaults.style, frame: defaults.frame, label: pack.label }}
        brand={{ voice: brand.tone.slice(0, 600), rules: brand.forbiddenClaims ? [brand.forbiddenClaims.slice(0, 280)] : [] }}
      />
    </div>
  );
}
