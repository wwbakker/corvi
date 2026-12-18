/** What a new configuration file starts as: the smallest text of its type that reads. */
import { serializeWorkflowDefinition } from "@corvi/change-workflow/model";
import { isoDate } from "@corvi/principles/model";
import {
  CONFIG_FILE_EXTENSIONS,
  CONFIG_FILE_LABELS,
  CONFIG_FILE_TYPES,
  type ConfigFileType,
} from "@corvi/contracts/config-files";

const STARTERS: Readonly<Record<ConfigFileType, (name: string) => string>> = {
  script: (name) => `---\nlabel: ${name}\ntarget: new\nnotify: on-failure\n---\necho "${name}"\n`,
  prompt: (name) => `---\nlabel: ${name}\ntarget: active\n---\nWhat to tell the agent.\n`,
  // No harness: the subagent runs the change's default until the file names one.
  subagent: (name) => `---\nlabel: ${name}\n---\n`,
  harness: (name) => `---\nlabel: ${name}\n---\n`,
  step: (name) => `---\nlabel: ${name}\nkind: agent\n---\nWhat to do in this step, and when it is done.\n`,
  workflow: (name) =>
    serializeWorkflowDefinition({
      label: name,
      instructions: "",
      start: "plan",
      steps: [
        { id: "plan", label: "Plan", kind: "agent", halt: false, instructions: "", position: { x: 0, y: 0 } },
      ],
      edges: [],
    }),
  // Written today: its context is as fresh as it gets.
  principle: () =>
    `---\nsummary: What this principle values, in one sentence.\ncontext: >\n  What is true now that makes it matter.\nreviewed: ${isoDate(new Date())}\n---\n`,
  decision: () =>
    `---\nsummary: What was decided, in one sentence.\nfrom: []\ncontext: >\n  What is true now that led to this choice.\nreviewed: ${isoDate(new Date())}\n---\n\n## Trade-off\n\nWhat it costs.\n`,
};

/** One "New…" entry per type: its label (the menu says "New <label>"), the name it starts from,
 * and how its text is made. */
export const starters: readonly {
  readonly type: ConfigFileType;
  readonly label: string;
  readonly name: string;
  /** Made when the file is: a design principle's or decision's says the day it is written. */
  readonly text: () => string;
}[] = CONFIG_FILE_TYPES.map((type) => ({
  type,
  label: CONFIG_FILE_LABELS[type],
  name: `new${CONFIG_FILE_EXTENSIONS[type]}`,
  text: () => STARTERS[type]("new"),
}));
