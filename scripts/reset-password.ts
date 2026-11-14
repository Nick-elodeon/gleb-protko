/**
 * Reset a user's password from the server shell (no e-mail infrastructure needed).
 *   npm run reset-password -- user@example.com            generates a temporary password and prints it
 *   npm run reset-password -- user@example.com 'NewPass1' sets the given one (min 10 characters)
 * All existing sessions of that user stop working (the session carries a password fingerprint).
 */
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { db, schema, closeDb } from "../src/lib/db";

async function main() {
  const [email, given] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!email) { console.error("Usage: reset-password <email> [new-password]"); process.exit(2); }
  const password = given ?? randomBytes(9).toString("base64url");
  if (password.length < 10) { console.error("Password must be at least 10 characters."); process.exit(2); }
  const [u] = await db().select().from(schema.users).where(eq(schema.users.email, email.trim().toLowerCase()));
  if (!u) { console.error(`No user with e-mail ${email}`); process.exit(1); }
  await db().update(schema.users).set({ passwordHash: await bcrypt.hash(password, 12), active: true }).where(eq(schema.users.id, u.id));
  console.log(`Password for ${u.email} (${u.role}) reset.${given ? "" : `\nTemporary password: ${password}\nAsk the user to change it after signing in.`}`);
  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
