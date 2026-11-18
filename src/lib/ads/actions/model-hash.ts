import { createHash } from "node:crypto";
import type { AdsActionKind, AdsObjectState } from "@/lib/db/schema";
import { canonical } from "./canonical";

/** Idempotency key of an action: the same decision (approval) or the same automatic return always gives the same key. */
export const requestKeyFor = (origin: string, kind: AdsActionKind, platform: string, target: string, after: AdsObjectState) =>
  `${origin}:${kind}:${platform}:${target}:${createHash("sha1").update(canonical(after)).digest("hex").slice(0, 12)}`;
export const requestHashOf = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex");
