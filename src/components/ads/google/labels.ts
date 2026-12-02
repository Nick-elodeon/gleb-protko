import type { Business } from "@/lib/db/schema";

/** Names of the businesses on the Google screens (each business is drawn on its own, never summed with the other). */
export const BIZ_LABEL: Record<Business, string> = { homestory: "HomeStory", polar: "Polar" };
