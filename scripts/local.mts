/**
 * Run Gleb Protko on this computer at http://localhost:3000 — no Docker, no Postgres install.
 * A private Postgres runs from ./.local/db and stops with this script (Ctrl+C).
 *   npm run local
 */
import EmbeddedPostgres from "embedded-postgres";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { platform } from "node:os";

const DIR = ".local";
const PORT = Number(process.env.PORT ?? 3000);
const PG_PORT = 5544;
mkdirSync(DIR, { recursive: true });

// stable secrets for this machine
const secretFile = `${DIR}/secret`;
if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32).toString("hex"));
const firstRun = !existsSync(`${DIR}/db/PG_VERSION`);

const pg = new EmbeddedPostgres({
  databaseDir: `${DIR}/db`, user: "gp", password: "gp", port: PG_PORT, persistent: true,
  createPostgresUser: process.getuid?.() === 0, // postgres refuses to run as root
  onLog: () => {}, onError: () => {},
});
if (firstRun) { console.log("Готовлю базу данных (один раз)…"); await pg.initialise(); }
await pg.start();
if (firstRun) await pg.createDatabase("gp");

const env = {
  ...process.env,
  DATABASE_URL: `postgres://gp:gp@localhost:${PG_PORT}/gp`,
  AUTH_SECRET: readFileSync(secretFile, "utf8").trim(),
  APP_URL: `http://localhost:${PORT}`,
  STORAGE_DRIVER: "local",
  NODE_ENV: "production",
  ALLOW_DEMO: "1",
  OWNER_EMAIL: "gleb@local", OWNER_PASSWORD: "demo-gleb", OWNER_NAME: "Глеб",
};
const run = (args: string[]) => {
  const r = spawnSync("npm", ["run", "-s", ...args], { env, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`npm run ${args.join(" ")} failed`);
};
run(["db:migrate"]);
if (firstRun) {
  run(["seed"]);
  run(["seed:demo"]);
}

const kids = [
  spawn("npx", ["next", "start", "-p", String(PORT)], { env, stdio: ["ignore", "ignore", "inherit"] }),
  spawn("npm", ["run", "-s", "worker"], { env, stdio: ["ignore", "ignore", "inherit"] }),
];
const url = `http://localhost:${PORT}`;
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${url}/api/health`)).ok) break; } catch { /* starting */ }
  await new Promise((r) => setTimeout(r, 1000));
}
console.log(`\n  Gleb Protko работает: ${url}\n  Вход: gleb@local / demo-gleb (демо-данные)\n  Остановить: Ctrl+C\n`);
if (platform() === "darwin") spawn("open", [url]);

let stopping = false;
const stop = async () => {
  if (stopping) return; stopping = true;
  console.log("\nОстанавливаю…");
  for (const k of kids) k.kill("SIGTERM");
  await pg.stop().catch(() => {});
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
