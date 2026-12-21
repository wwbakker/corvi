/** Corvi's skills: what a `SKILL.md` must say, which skill of a name is given to a harness, and
 * which a pane gets for each mode of a profile's skills section. */
import { describe, expect, test } from "bun:test";

import type { HarnessProfileSkillsSection } from "../src/harnessProfileFields.ts";
import {
  discoverSkills,
  ownSkillsOf,
  readSkillMarkdown,
  selectCorviSkills,
  skillSourcesOf,
  type CorviSkill,
  type SkillFolder,
} from "../src/skills.ts";

const skillText = (name: string, description = `What ${name} does.`): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n`;

const folder = (overrides: Partial<SkillFolder> & { readonly id: string }): SkillFolder => {
  const name = overrides.id.slice(overrides.id.lastIndexOf("/") + 1);
  return {
    source: "workspace",
    origin: "personal",
    path: `/config/${overrides.id}`,
    text: skillText(name),
    ...overrides,
  };
};

describe("readSkillMarkdown", () => {
  test("a SKILL.md names its folder and says what it is for", () => {
    expect(readSkillMarkdown(skillText("review"), "review")).toEqual({
      name: "review",
      description: "What review does.",
    });
  });

  test("each way it is not a skill is a problem", () => {
    const problems = (text: string, folderName = "review"): readonly string[] => {
      const read = readSkillMarkdown(text, folderName);
      return "problems" in read ? read.problems : [];
    };
    expect(problems("no frontmatter")).toEqual(["SKILL.md has no frontmatter with name and description"]);
    expect(problems("---\ndescription: x\n---\n")).toEqual(["SKILL.md: name is missing"]);
    expect(problems(skillText("other"))[0]).toContain('is not the folder\'s name "review"');
    expect(problems(skillText("Review"), "Review")[0]).toContain("lowercase");
    expect(problems("---\nname: review\n---\n")).toEqual(["SKILL.md: description is missing"]);
  });
});

describe("discoverSkills", () => {
  test("a skill in a folder of its own is given, by its folder's name", () => {
    const found = discoverSkills([folder({ id: "skills/review" })]);
    expect(found.skills).toEqual([
      {
        key: "workspace:skills/review",
        id: "skills/review",
        name: "review",
        description: "What review does.",
        source: "workspace",
        origin: "personal",
        path: "/config/skills/review",
      },
    ]);
    expect(found.checks[0]?.problems).toEqual([]);
  });

  test("two skills of one name in one source are both flagged, and neither is given", () => {
    const found = discoverSkills([folder({ id: "a/review" }), folder({ id: "b/review" })]);
    expect(found.skills).toEqual([]);
    expect(found.checks.map((check) => check.problems.length)).toEqual([1, 1]);
  });

  test("so are two repositories' of one name", () => {
    const found = discoverSkills([
      folder({ id: "review", source: "repository", origin: "api" }),
      folder({ id: "review", source: "repository", origin: "web" }),
    ]);
    expect(found.skills).toEqual([]);
  });

  test("a repository's skill hides the workspace's of its name, which says so", () => {
    const found = discoverSkills([
      folder({ id: "review" }),
      folder({ id: "review", source: "repository", origin: "api", path: "/api/.corvi/review" }),
    ]);
    expect(found.skills.map((skill) => skill.key)).toEqual(["repository:api:review"]);
    const workspace = found.checks.find((check) => check.folder.source === "workspace");
    expect(workspace?.warnings).toEqual([
      "hidden by repository:api:review: a harness gets that skill of this name",
    ]);
  });

  test("an unreadable or broken SKILL.md is flagged and not given", () => {
    const found = discoverSkills([folder({ id: "gone", text: undefined }), folder({ id: "bad", text: "x" })]);
    expect(found.skills).toEqual([]);
    expect(found.checks.map((check) => check.problems[0])).toEqual([
      "SKILL.md cannot be read",
      "SKILL.md has no frontmatter with name and description",
    ]);
  });
});

describe("selection by mode", () => {
  const skill = (name: string): CorviSkill => ({
    key: `workspace:${name}`,
    id: name,
    name,
    description: name,
    source: "workspace",
    path: `/config/skills/${name}`,
  });
  const all = [skill("review"), skill("deploy"), skill("docs")];
  const section = (partial: Partial<HarnessProfileSkillsSection>): HarnessProfileSkillsSection => ({
    include: [],
    exclude: [],
    ...partial,
  });
  const names = (picked: readonly CorviSkill[]): readonly string[] => picked.map((one) => one.name);

  test("each mode turns on its sources; absent is all", () => {
    expect(skillSourcesOf(undefined)).toEqual({ harness: true, corvi: true });
    expect(skillSourcesOf("all")).toEqual({ harness: true, corvi: true });
    expect(skillSourcesOf("harness")).toEqual({ harness: true, corvi: false });
    expect(skillSourcesOf("corvi")).toEqual({ harness: false, corvi: true });
    expect(skillSourcesOf("none")).toEqual({ harness: false, corvi: false });
  });

  test("Corvi's skills: all of them where Corvi is on, none where it is off", () => {
    expect(names(selectCorviSkills(all, section({})))).toEqual(["review", "deploy", "docs"]);
    expect(names(selectCorviSkills(all, section({ mode: "corvi" })))).toEqual(["review", "deploy", "docs"]);
    expect(names(selectCorviSkills(all, section({ mode: "harness" })))).toEqual([]);
    expect(names(selectCorviSkills(all, section({ mode: "none" })))).toEqual([]);
  });

  test("exclude takes one out of a source that is on, by name or by its folder", () => {
    expect(names(selectCorviSkills(all, section({ exclude: ["deploy"] })))).toEqual(["review", "docs"]);
    expect(
      names(selectCorviSkills(all, section({ mode: "corvi", exclude: ["/config/skills/docs"] }))),
    ).toEqual(["review", "deploy"]);
    expect(names(selectCorviSkills(all, section({ exclude: ["/config/skills"] })))).toEqual([]);
  });

  test("include adds one back from a source that is off; exclude still wins", () => {
    expect(names(selectCorviSkills(all, section({ mode: "none", include: ["review"] })))).toEqual(["review"]);
    expect(names(selectCorviSkills(all, section({ mode: "harness", include: ["docs"] })))).toEqual(["docs"]);
    expect(
      names(selectCorviSkills(all, section({ mode: "none", include: ["review"], exclude: ["review"] }))),
    ).toEqual([]);
  });

  test("the program's own skills: all but the excluded where they are on, else only the included", () => {
    const corvi = ["review"];
    expect(ownSkillsOf(section({ exclude: ["mine", "review"] }), corvi)).toEqual({
      kind: "all",
      except: ["mine"],
    });
    expect(ownSkillsOf(section({ mode: "corvi", include: ["mine", "review", "/a/path"] }), corvi)).toEqual({
      kind: "only",
      names: ["mine"],
    });
    expect(ownSkillsOf(section({ mode: "none", include: ["mine"], exclude: ["mine"] }), corvi)).toEqual({
      kind: "only",
      names: [],
    });
  });
});
