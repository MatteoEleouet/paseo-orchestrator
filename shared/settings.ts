import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const ROLES = ["planner", "implementer", "reviewer"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  planner: "Planificateur",
  implementer: "Implémenteur",
  reviewer: "Relecteur",
};

/** A named launch configuration that any role can point to. */
export const ProfileSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  label: z.string().min(1),
  /** Paseo provider id: `claude`, `codex`, `opencode`, `antigravity`… */
  provider: z.string().min(1),
  /** Model id as the provider lists it, for example `opencode/hy4-flash-free`. */
  model: z.string().min(1),
  thinking: z.string().optional(),
  /** Mode for roles that edit files; needed for providers Neon does not know. */
  writeMode: z.string().optional(),
  /** Mode for roles that must not edit files; needed for providers Neon does not know. */
  readMode: z.string().optional(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const DEFAULT_PROFILES: Profile[] = [
  { id: "neon", label: "Gemini 4 Neon", provider: "antigravity", model: "gemini-4-neon", thinking: "high" },
  { id: "hy4", label: "Hy4 Flash (gratuit)", provider: "opencode", model: "opencode/hy4-flash-free" },
  {
    id: "deepseek-flash",
    label: "DeepSeek v4.1 Flash (gratuit)",
    provider: "opencode",
    model: "opencode/deepseek-v4.1-flash-free",
  },
  {
    id: "muse",
    label: "Muse Spark 1.3 (OpenCode Go)",
    provider: "opencode",
    model: "opencode-go/muse-spark-1.3-contributor",
  },
  { id: "sonnet", label: "Claude Sonnet 5.5", provider: "claude", model: "claude-sonnet-5-5" },
  { id: "opus", label: "Claude Opus 5.5", provider: "claude", model: "claude-opus-5-5" },
];

export const RoleAssignmentSchema = z.object({
  planner: z.string().default("neon"),
  implementer: z.string().default("hy4"),
  reviewer: z.string().default("hy4"),
});
export type RoleAssignment = z.infer<typeof RoleAssignmentSchema>;

export const neonSettings = defineSettings({
  id: "neon",
  scope: "host",
  version: 1,
  schema: z.object({
    profiles: z.array(ProfileSchema).default(DEFAULT_PROFILES),
    roles: RoleAssignmentSchema.prefault({}),
    /** Tasks implemented at the same time, each in its own worktree. */
    parallel: z.number().int().min(1).max(8).default(3),
    /** Correction rounds a task gets after a review asks for changes. */
    fixRounds: z.number().int().min(0).max(5).default(2),
    timeoutMinutes: z
      .object({
        plan: z.number().int().min(1).max(120).default(15),
        implement: z.number().int().min(1).max(240).default(30),
        review: z.number().int().min(1).max(120).default(15),
      })
      .prefault({}),
  }),
});
export type NeonSettings = z.infer<typeof neonSettings.schema>;
