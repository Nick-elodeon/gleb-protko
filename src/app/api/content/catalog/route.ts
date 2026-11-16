import { z } from "zod";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { listSources, addSource, listItems, catalogCounts, updateItem, bulkUpdate, addManualItem, removeItems, importDocument } from "@/lib/content/carousel/catalog";
import { enqueue, Q } from "@/lib/queue";

const biz = (req: Request) => BusinessId.parse(new URL(req.url).searchParams.get("business") ?? "polar");

export const GET = route(async (req: Request) => {
  const business = biz(req);
  await guard(business, "content.knowledge");
  const u = new URL(req.url);
  return json({ sources: await listSources(business), counts: await catalogCounts(business), items: await listItems(business, { status: u.searchParams.get("status") ?? undefined, q: u.searchParams.get("q") ?? undefined, limit: 200 }) });
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add_site"), url: z.string().max(500) }),
  z.object({ action: z.literal("crawl"), sourceId: z.string().uuid() }),
  z.object({ action: z.literal("import"), text: z.string().min(3).max(300_000), title: z.string().max(120).optional() }),
  z.object({ action: z.literal("add_item"), title: z.string().trim().min(1).max(200), price: z.union([z.string(), z.number()]).nullish(), url: z.string().max(500).nullish(), category: z.string().max(80).nullish() }),
  z.object({ action: z.literal("update"), id: z.string().uuid(), patch: z.record(z.string(), z.unknown()) }),
  z.object({ action: z.literal("bulk"), ids: z.array(z.string().uuid()).min(1).max(500), patch: z.record(z.string(), z.unknown()) }),
  z.object({ action: z.literal("remove"), ids: z.array(z.string().uuid()).min(1).max(500) }),
]);

export const POST = route(async (req: Request) => {
  const business = biz(req);
  const { actor } = await guard(business, "content.knowledge");
  const a = Action.parse(await req.json());
  switch (a.action) {
    case "add_site": { const src = await addSource(business, { kind: "site", url: a.url }, actor); await enqueue(Q.crawlCatalog, { sourceId: src.id }); return json({ source: src, queued: true }); }
    case "crawl": await enqueue(Q.crawlCatalog, { sourceId: a.sourceId }); return json({ queued: true });
    case "import": return json(await importDocument(business, a.text, actor, a.title));
    case "add_item": return json({ item: await addManualItem(business, a, actor) });
    case "update": return json({ item: await updateItem(a.id, business, a.patch, actor) });
    case "bulk": return json(await bulkUpdate(business, a.ids, a.patch, actor));
    case "remove": return json(await removeItems(business, a.ids));
  }
});
