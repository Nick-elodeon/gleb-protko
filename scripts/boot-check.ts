/** `npm run boot-check`: cloud-start.sh runs it before migrations; a fatal key problem stops the container with a clear log line. */
import { assertBoot } from "../src/lib/boot-check";

try {
  assertBoot("start");
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
