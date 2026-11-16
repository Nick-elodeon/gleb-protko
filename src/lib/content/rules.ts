/**
 * Engine rules and consumers of wave 5 «Контент» (package A owns the file, packages append): imported by
 * `src/lib/engine/index.ts`, so every process that runs the engine loads them.
 *
 * How to add a rule (requests-w5.md §5): `defineRule({ key: "content.<name>", … })` in your package file
 * (`src/lib/content/<pkg>/rules.ts`), then one `import "./<pkg>/rules";` line at the END of this file.
 * Rules start at level У0/У1 and `enabled: false` (DEFERRED №11: one switch per rule, off by default).
 */
export {};
import "./d/rules";
// ---- package E «Публикации и подключения»: consumers of post.approved / delivery.status_changed / social.connection_changed
import "./publish/rules";
// ---- package F «Реклама, SEO, Лаборатория»
import "./f/rules";
