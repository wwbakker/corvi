import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * A form shows the fields of a configuration file from a list of the window's own, `core/fields.blood`, and the server
 * reads the file. Here the list is held to what the server's code asks a file for, so that a field or a choice that is
 * new there is not missing from the form.
 */

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

type Fields = Readonly<Record<string, string>>;

/** By field: its choices, or nothing. */
const shown = (kind: string): Fields =>
  Object.fromEntries(
    [...read("window/core/fields.blood").matchAll(/of: "(\w+)", name: "(\w+)", kind: "(\w+)"(.*)/g)]
      .filter(([, of, name]) => of === kind && name !== "body")
      .map(([, , name, , rest]) => [name!, /choices: "([^"]*)"/.exec(rest!)?.[1] ?? ""]),
  );

const READERS = {
  script: ["server/configuration/src/scripts.blood", "read_script"],
  prompt: ["server/configuration/src/scripts.blood", "read_prompt"],
  query: ["server/configuration/src/queries.blood", "read_query"],
  harness: ["server/configuration/src/profiles.blood", "read_profile"],
  principle: ["server/configuration/src/principles.blood", "read_principle"],
  skill: ["server/configuration/src/skills.blood", "read_skill"],
} as const;

const PHASES = "Ideation Implementation Verification Blocked";

const bodyOf = (path: string, name: string): string => {
  const body = new RegExp(`^(?:pub )?fn (?:Reading\\.)?${name}\\(.*?^\\}`, "ms").exec(read(path))?.[0];
  if (body === undefined) throw new Error(`${path} has no ${name}`);
  return body;
};

/** What the function that reads such a file asks it for. */
const asked = (kind: keyof typeof READERS): Fields => {
  const [path, reader] = READERS[kind];
  const own = bodyOf(path!, reader!);
  // Two kinds of file share the function that reads this one.
  const body = own.includes("reading.usable_in(")
    ? own + bodyOf("server/configuration/src/parts.blood", "usable_in")
    : own;
  const found: Record<string, string> = {};
  for (const [, called] of body.matchAll(/reading\.(label|phases)\(\)/g))
    found[called!] = called === "phases" ? `${PHASES} Completed Cancelled` : "";
  for (const [, field, list] of body.matchAll(
    /(?:reading\.(?:text|flag|choices?|section|has|programs)|corvi_base\.(?:field|text_field|flag_field))\((?:reading\.fields, |fields, |raw, )?"(\w+)"(?:, at)?(?:, (\[[^\]]*\]|modes|corvi_core\.FLOW_PHASES))?/g,
  )) {
    const choices =
      list === "modes"
        ? "all none"
        : list?.startsWith("[")
          ? list
              .replace(/[[\]",]+/g, " ")
              .replace(/\s+/g, " ")
              .trim()
          : list === undefined
            ? ""
            : PHASES;
    found[field!] = choices || (found[field!] ?? "");
  }
  return found;
};

const without = (fields: Fields, ...names: readonly string[]): Fields =>
  Object.fromEntries(Object.entries(fields).filter(([name]) => !names.includes(name)));

test("a form has every field and every choice that the server reads", () => {
  // Read to say that it belongs to the other kind.
  const script: Fields = { ...without(asked("script"), "submit"), notify: "false true on-failure" };
  expect(script).toEqual(shown("script"));
  expect(without(asked("prompt"), "notify", "keepOpen", "onCreate")).toEqual(shown("prompt"));
  expect(asked("query")).toEqual(shown("query"));
  // Which efforts there are is the harness's.
  const effort = "off minimal low medium high xhigh max";
  const profile: Fields = { ...asked("harness"), effort };
  expect(without(profile, "phases")).toEqual(shown("harness"));
  expect(profile).toEqual(shown("subagent"));
  // A step's file is read by the window and the server with the same code.
  const step = [
    ...read("window/core/flow_files.blood").matchAll(/^priv fn step_(?:fields|names)\(.*?^\}/gms),
  ].join();
  const inStep = [...step.matchAll(/\(json, (?:&?\[)?"(\w+)"/g)].map(([, name]) => name!);
  expect([...new Set(["label", "enabled", ...inStep])].sort()).toEqual(Object.keys(shown("step")).sort());
  expect(without(asked("principle"), "from", "id", "because")).toEqual(shown("principle"));
  expect(without(asked("principle"), "priority", "id", "because")).toEqual(shown("decision"));
  expect(asked("skill")).toEqual(without(shown("skill"), "license"));
});
