import type { Migration } from "./migration.ts";
import { scriptsAndPrompts } from "./2026-12-18-scripts-and-prompts.ts";
import { changeHarnessProfiles } from "./2026-12-22-change-harness-profiles.ts";
import { feedbackRepositories } from "./2026-12-22-feedback-repositories.ts";
import { harnessProfileDefaults } from "./2026-12-22-harness-profile-defaults.ts";
import { notesIntoExtension } from "./2026-12-22-notes-into-extension.ts";
import { poolsOfMachines } from "./2026-12-22-pools-of-machines.ts";

/** Every migration, in the order they run: by id. */
export const MIGRATIONS: readonly Migration[] = [
  scriptsAndPrompts,
  changeHarnessProfiles,
  feedbackRepositories,
  harnessProfileDefaults,
  notesIntoExtension,
  poolsOfMachines,
];
