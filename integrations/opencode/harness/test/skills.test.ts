/** Corvi's skills in opencode: the pane's skills folder among its skill paths, and its own skills
 * hidden by permission rules, for each mode of the profile's skills section. */
import { describe, expect, test } from "bun:test";

import type { HarnessProfileFields, HarnessProfileSkillsSection } from "@corvi/agents/harness-profile-fields";
import { opencode } from "../src/node/index.ts";
import { opencodeConfigContent } from "../src/node/config.ts";

const fieldsWith = (skills: Partial<HarnessProfileSkillsSection>): HarnessProfileFields => ({
  extensions: { include: [], exclude: [] },
  skills: { include: [], exclude: [], ...skills },
  packages: { include: [], exclude: [] },
  mcp: { include: [], exclude: [] },
});

/** The skill rules a profile adds to the pane's opencode config. */
const rulesOf = (skills: Partial<HarnessProfileSkillsSection>, corviSkills: readonly string[]): unknown => {
  const variables = opencode.profileVariables(fieldsWith(skills), {}, { corviSkills });
  const content = variables["OPENCODE_CONFIG_CONTENT"];
  if (content === undefined) return [];
  return (JSON.parse(content) as { permissions?: readonly unknown[] }).permissions ?? [];
};

test("a pane's skills folder is one of opencode's skill paths, once, after the user's own", () => {
  const content = (existing: string | undefined): unknown =>
    (
      JSON.parse(opencodeConfigContent(existing, {}, { ownSubagents: true, skillsDir: "/s/abc" })!) as {
        skills?: unknown;
      }
    ).skills;
  expect(content(undefined)).toEqual(["/s/abc/skills"]);
  expect(content(JSON.stringify({ skills: ["/mine", "/s/abc/skills"] }))).toEqual(["/mine", "/s/abc/skills"]);
  // opencode's older `{ paths, urls }` is the user's, left alone.
  expect(content(JSON.stringify({ skills: { paths: ["/mine"] } }))).toEqual({ paths: ["/mine"] });
  // No skills folder, no skill paths.
  expect(
    (JSON.parse(opencodeConfigContent(undefined, {}, { ownSubagents: true })!) as { skills?: unknown })
      .skills,
  ).toBeUndefined();
});

test("every pane's opencode gets the pane's skills folder from its environment", () => {
  const env = opencode.paneEnvironment({}, { ownSubagents: true, mcpEnvironment: {}, skillsDir: "/s/abc" });
  const layer = JSON.parse(env["OPENCODE_CONFIG_CONTENT"]!) as { skills: readonly string[] };
  expect(layer.skills).toEqual(["/s/abc/skills"]);
});

describe("its own skills, by mode", () => {
  const corvi = ["review"];
  test("all and harness keep them, but the excluded", () => {
    expect(rulesOf({}, corvi)).toEqual([]);
    expect(rulesOf({ mode: "harness" }, [])).toEqual([]);
    expect(rulesOf({ exclude: ["mine", "review"] }, ["deploy"])).toEqual([
      { action: "skill", resource: "mine", effect: "deny" },
      { action: "skill", resource: "review", effect: "deny" },
    ]);
  });

  test("corvi hides them all but Corvi's", () => {
    expect(rulesOf({ mode: "corvi" }, corvi)).toEqual([
      { action: "skill", resource: "*", effect: "deny" },
      { action: "skill", resource: "review", effect: "allow" },
    ]);
  });

  test("none hides them all; include lets one back", () => {
    expect(rulesOf({ mode: "none" }, [])).toEqual([{ action: "skill", resource: "*", effect: "deny" }]);
    expect(rulesOf({ mode: "none", include: ["mine"] }, [])).toEqual([
      { action: "skill", resource: "*", effect: "deny" },
      { action: "skill", resource: "mine", effect: "allow" },
    ]);
  });

  test("the rules go into the layer the model already set", () => {
    const fields = { ...fieldsWith({ mode: "none" }), model: "x/y" };
    const layer = JSON.parse(
      opencode.profileVariables(fields, {}, { corviSkills: [] })["OPENCODE_CONFIG_CONTENT"]!,
    ) as { model: string; permissions: readonly unknown[] };
    expect(layer.model).toBe("x/y");
    expect(layer.permissions).toEqual([{ action: "skill", resource: "*", effect: "deny" }]);
  });
});
