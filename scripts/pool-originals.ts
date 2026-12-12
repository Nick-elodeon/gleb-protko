/**
 * Owner 12.12: pool originals lost on 09.12 by the old dropWorkingCopy bug (IMG_2450, IMG_2446, IMG_2447, IMG_2444, IMG_2439 — the montage
 * died on «ffprobe … No such file or directory»). Idempotent: run it any number of times. Nothing is ever deleted.
 *   npx tsx --tsconfig tsconfig.worker.json scripts/pool-originals.ts                       every pool video / voice: check, recover, mark
 *   npx tsx --tsconfig tsconfig.worker.json scripts/pool-originals.ts 5efd100d 13329872     only these (asset or material id prefixes)
 *   … --no-recover                                                                         only check and mark (no Telegram download)
 * A file that is there clears an old «lost» mark; a missing one is fetched again by its Telegram file_id (bytes must match the stored
 * SHA-256), else marked lost — «Материалы» / «Из Материалов» then show «Файл потерян — пришлите заново», and sending it to the bot again
 * puts the bytes back into the same material (ingest.ts).
 */
import { closeDb } from "../src/lib/db";
import { checkPoolOriginals } from "../src/lib/pool/originals";

async function main() {
  const args = process.argv.slice(2);
  const ids = args.filter((a) => /^[0-9a-f-]{6,36}$/iu.test(a));
  const r = await checkPoolOriginals({ recover: !args.includes("--no-recover"), ids, log: (l) => console.log(l) });
  console.log(`checked ${r.checked}: ok ${r.ok}, recovered ${r.recovered}, lost ${r.lost.length}, storage not answering ${r.unknown}`);
  for (const x of r.lost) console.log(`LOST\t${x.id}\t${x.name ?? "—"}`);
}

main().then(() => closeDb()).catch(async (e) => { console.error(e); await closeDb(); process.exit(1); });
