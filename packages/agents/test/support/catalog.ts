/** A harness catalog for this package's tests: the harnesses the fixtures name, with what each
 * acts on. The real one is the server's registry; this package knows no harness. */
import type { HarnessCatalog } from "../../src/harnessProfileDiscovery.ts";

export const TEST_CATALOG: HarnessCatalog = {
  support: new Map([
    ["pi", { program: "pi", sections: true, instructions: true, efforts: "any" }],
    [
      "claude",
      {
        program: "claude",
        sections: false,
        instructions: false,
        efforts: ["low", "medium", "high", "xhigh", "max"],
      },
    ],
    ["opencode", { program: "opencode", sections: false, instructions: false, efforts: "none" }],
    [
      "antigravity",
      {
        program: "agy",
        sections: false,
        instructions: false,
        efforts: ["low", "medium", "high", "xhigh", "max"],
      },
    ],
  ]),
  defaultBase: "pi",
};
