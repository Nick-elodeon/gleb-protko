/**
 * Remove DEMO data (contacts tagged "demo" and everything attached to them). Never touches contacts without the tag.
 *   npm run wipe-demo                 dry run: prints what would be deleted
 *   npm run wipe-demo -- --yes        delete (one transaction)
 *   npm run wipe-demo -- --adopt-legacy   first tag contacts of an old demo seed (conversations "demo-*") with "demo"
 */
import { sql } from "drizzle-orm";
import { db, closeDb } from "../src/lib/db";

const yes = process.argv.includes("--yes");
const adopt = process.argv.includes("--adopt-legacy");

type Row = Record<string, unknown>;

/** Phones of the people created by the first version of seed-demo (before the tag existed). */
const LEGACY_DEMO_PHONES = ["+37126114502", "+37129331877", "+37128402219", "+37125508813", "+37122019944", "+37126677120", "+37129900451", "+37127745390", "+37124418806", "+37128116230", "+37126093317", "+37121157702", "+37129564418", "+37125882013", "+37126701594"];

async function main() {
  const d = db();
  if (adopt) {
    const r = (await d.execute(sql`
      update contacts set tags = tags || '["demo"]'::jsonb
      where not (tags ? 'demo') and (id in (select contact_id from conversations where external_id like 'demo-%')
        or id in (select contact_id from bookings where source = 'demo' and contact_id is not null)
        or phone = any(${sql.raw(`array[${LEGACY_DEMO_PHONES.map((x) => `'${x}'`).join(",")}]`)}))
      returning id`)) as unknown as Row[];
    console.log(`tagged ${r.length} legacy demo contacts`);
  }
  const demo = sql`(select id from contacts where tags ? 'demo')`;
  const demoOrders = sql`(select id from orders where contact_id in ${demo})`;
  const steps: [name: string, count: ReturnType<typeof sql>, del: ReturnType<typeof sql>][] = [
    ["messages", sql`select count(*)::int n from messages where conversation_id in (select id from conversations where contact_id in ${demo})`, sql`delete from messages where conversation_id in (select id from conversations where contact_id in ${demo})`],
    ["conversations", sql`select count(*)::int n from conversations where contact_id in ${demo}`, sql`delete from conversations where contact_id in ${demo}`],
    ["payments", sql`select count(*)::int n from payments where contact_id in ${demo} or order_id in ${demoOrders}`, sql`delete from payments where contact_id in ${demo} or order_id in ${demoOrders}`],
    ["quotes", sql`select count(*)::int n from quotes where order_id in ${demoOrders}`, sql`delete from quotes where order_id in ${demoOrders}`],
    ["orders", sql`select count(*)::int n from orders where contact_id in ${demo}`, sql`delete from orders where contact_id in ${demo}`],
    ["deals", sql`select count(*)::int n from deals where contact_id in ${demo}`, sql`delete from deals where contact_id in ${demo}`],
    ["tasks", sql`select count(*)::int n from tasks where contact_id in ${demo} or ref_key like 'demo:%'`, sql`delete from tasks where contact_id in ${demo} or ref_key like 'demo:%'`],
    ["activities", sql`select count(*)::int n from activities where contact_id in ${demo}`, sql`delete from activities where contact_id in ${demo}`],
    ["bookings", sql`select count(*)::int n from bookings where contact_id in ${demo} or source = 'demo'`, sql`delete from bookings where contact_id in ${demo} or source = 'demo'`],
    ["passes", sql`select count(*)::int n from passes where contact_id in ${demo}`, sql`delete from passes where contact_id in ${demo}`],
    ["claims", sql`select count(*)::int n from webhook_events w where provider = 'claim' and exists (select 1 from contacts c where c.tags ? 'demo' and position(c.id::text in w.dedupe_key) > 0)`,
      sql`delete from webhook_events w where provider = 'claim' and exists (select 1 from contacts c where c.tags ? 'demo' and position(c.id::text in w.dedupe_key) > 0)`],
    ["feedback", sql`select count(*)::int n from feedback where contact_id in ${demo}`, sql`delete from feedback where contact_id in ${demo}`],
    ["consent_records", sql`select count(*)::int n from consent_records where contact_id in ${demo}`, sql`delete from consent_records where contact_id in ${demo}`],
    ["waivers", sql`select count(*)::int n from waivers where contact_id in ${demo}`, sql`delete from waivers where contact_id in ${demo}`],
    ["client_links", sql`select count(*)::int n from client_links where contact_id in ${demo}`, sql`delete from client_links where contact_id in ${demo}`],
    ["campaigns", sql`select count(*)::int n from campaigns where segment ? 'demo'`, sql`delete from campaigns where segment ? 'demo'`],
    ["ad_insights_daily", sql`select count(*)::int n from ad_insights_daily where raw ? 'demo'`, sql`delete from ad_insights_daily where raw ? 'demo'`],
    ["contacts", sql`select count(*)::int n from contacts where tags ? 'demo'`, sql`delete from contacts where tags ? 'demo'`],
    // wave 5 demo data (seed-demo: ads and SEO of package F; seed-demo-content: plan, knowledge, trend of package D). Real rows have other keys.
    ["ads_ad_daily", sql`select count(*)::int n from ads_ad_daily where campaign_id like 'demo-%'`, sql`delete from ads_ad_daily where campaign_id like 'demo-%'`],
    ["ads_activity", sql`select count(*)::int n from ads_activity where object_id like 'demo-%'`, sql`delete from ads_activity where object_id like 'demo-%'`],
    ["seo_audit_runs", sql`select count(*)::int n from seo_audit_runs where url like 'https://demo-%'`, sql`delete from seo_audit_runs where url like 'https://demo-%'`],
    ["content_ideas", sql`select count(*)::int n from content_ideas where details ? 'demo'`, sql`delete from content_ideas where details ? 'demo'`],
    ["knowledge_entries", sql`select count(*)::int n from knowledge_entries where source = 'demo'`, sql`delete from knowledge_entries where source = 'demo'`],
    ["manual_trends", sql`select count(*)::int n from manual_trends where title = 'Холодная вода после сауны: «30 секунд»'`, sql`delete from manual_trends where title = 'Холодная вода после сауны: «30 секунд»'`],
  ];
  const [{ n: demoCount }] = (await d.execute(sql`select count(*)::int n from contacts where tags ? 'demo'`)) as unknown as { n: number }[];
  const [{ n: realCount }] = (await d.execute(sql`select count(*)::int n from contacts where not (tags ? 'demo')`)) as unknown as { n: number }[];
  console.log(`contacts tagged demo: ${demoCount}; other contacts (kept): ${realCount}`);
  let wave5 = 0;
  for (const [name, count] of steps.slice(steps.findIndex(([n]) => n === "ads_ad_daily"))) { const [{ n }] = (await d.execute(count)) as unknown as { n: number }[]; wave5 += n; if (n) console.log(`  wave 5 demo ${name}: ${n}`); }
  if (!demoCount && !wave5) { console.log("Nothing to delete."); await closeDb(); return; }

  if (!yes) {
    for (const [name, count] of steps) {
      const [{ n }] = (await d.execute(count)) as unknown as { n: number }[];
      console.log(`  would delete ${String(n).padStart(5)}  ${name}`);
    }
    console.log("\nDry run. Run again with --yes to delete.");
    await closeDb();
    return;
  }
  await d.transaction(async (tx) => {
    for (const [name, count, del] of steps) {
      const [{ n }] = (await tx.execute(count)) as unknown as { n: number }[];
      await tx.execute(del);
      console.log(`  deleted ${String(n).padStart(5)}  ${name}`);
    }
  });
  console.log("Done. Contacts without the demo tag were not touched.");
  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
