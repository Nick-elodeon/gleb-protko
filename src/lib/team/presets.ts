/**
 * Role presets of the invite / person card (0058): one tap sets the job (→ role by `roleForJob`), the right flags, the businesses
 * and the section toggles. A preset is only a starting point: the owner can change anything after, and the preview «Что увидит» shows the result.
 */
import type { Business, Job } from "../db/schema";
import type { UserSections } from "../auth/sections";
import { t } from "@/i18n";

export const PRESET_IDS = ["owner", "manager_hs", "estimator", "installer", "seamstress", "admin_polar", "smm"] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export type Preset = {
  id: PresetId;
  job: Job;
  businesses: Business[];
  flags: { finance: boolean; health: boolean; export: boolean; approve: boolean };
  /** null = all sections (no narrowing). */
  sections: UserSections | null;
  /** The owner role is never given by an invite. */
  invitable: boolean;
};

const NONE = { finance: false, health: false, export: false, approve: false };

export const PRESETS: Record<PresetId, Preset> = {
  owner: { id: "owner", job: "owner", businesses: ["polar", "homestory"], flags: { finance: true, health: true, export: true, approve: true }, sections: null, invitable: false },
  manager_hs: { id: "manager_hs", job: "manager", businesses: ["homestory"], flags: NONE, sections: { allow: ["inbox", "clients", "tasks", "orders"] }, invitable: true },
  estimator: { id: "estimator", job: "manager", businesses: ["homestory"], flags: NONE, sections: { allow: ["clients", "tasks", "orders"] }, invitable: true },
  installer: { id: "installer", job: "master", businesses: ["homestory"], flags: NONE, sections: { allow: ["tasks", "orders"] }, invitable: true },
  seamstress: { id: "seamstress", job: "master", businesses: ["homestory"], flags: NONE, sections: { allow: ["orders", "tasks"] }, invitable: true },
  admin_polar: { id: "admin_polar", job: "admin", businesses: ["polar"], flags: NONE, sections: { allow: ["inbox", "clients", "bookings", "tasks"] }, invitable: true },
  smm: { id: "smm", job: "smm", businesses: ["polar", "homestory"], flags: NONE, sections: { allow: ["marketing", "content", "ads", "tasks"] }, invitable: true },
};

export const presetOf = (id: string | null | undefined): Preset | null => (id && (PRESET_IDS as readonly string[]).includes(id) ? PRESETS[id as PresetId] : null);

export function presetLabel(id: PresetId): string {
  switch (id) {
    case "owner": return t("team.preset.owner");
    case "manager_hs": return t("team.preset.manager_hs");
    case "estimator": return t("team.preset.estimator");
    case "installer": return t("team.preset.installer");
    case "seamstress": return t("team.preset.seamstress");
    case "admin_polar": return t("team.preset.admin_polar");
    case "smm": return t("team.preset.smm");
  }
}
