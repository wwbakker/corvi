import { expect, test } from "bun:test";
import { harnessProfileFields } from "@corvi/agents/fields";

import { withHarnessChoices } from "../src/harnesses/catalogFields.ts";

type Specs = ReturnType<typeof withHarnessChoices>;

test("harness: becomes a choice of the catalog's ids, and stays free text until there are some", () => {
  const harnessOf = (specs: Specs): Specs[number] | undefined =>
    specs.find((spec) => spec.name === "harness");
  expect(harnessOf(withHarnessChoices(harnessProfileFields, []))?.input.kind).toBe("text");
  expect(harnessOf(withHarnessChoices(harnessProfileFields, ["pi", "claude"]))?.input).toEqual({
    kind: "choice",
    choices: ["pi", "claude"],
  });
  // Every other field is left as it is.
  const others = (specs: Specs): Specs => specs.filter((spec) => spec.name !== "harness");
  expect(others(withHarnessChoices(harnessProfileFields, ["pi"]))).toEqual(others(harnessProfileFields));
});
