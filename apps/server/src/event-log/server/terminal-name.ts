/** What the log calls a terminal, from what its session was opened with. */

/** The session metadata that names the script a window was opened to run. */
export const SCRIPT_METADATA = "script";

export const terminalName = (metadata: Readonly<Record<string, string>>): string => {
  const script = metadata[SCRIPT_METADATA];
  if (script !== undefined) return `Script "${script}"`;
  if (metadata.subagentId !== undefined) return `The terminal of subagent ${metadata.subagentId}`;
  return metadata.agent === undefined ? "A terminal" : `A ${metadata.agent} terminal`;
};
