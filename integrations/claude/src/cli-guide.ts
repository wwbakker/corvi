/**
 * The one paragraph every agent in a Corvi terminal gets about `corvi` — behind the pane gate
 * (`CORVI_CHANGE_ID`, which the session sets in every pane), so Claude Code outside Corvi sees
 * nothing of this. The details live in the CLI's own group help (`corvi change`, `corvi action`,
 * `corvi subagent` each print theirs); this is only the pointer, deliberately a sentence or two,
 * because every session's context pays for it.
 *
 * Claude Code takes it as the `SessionStart` hook's `additionalContext`.
 */

/** The guide text. Kept identical to `integrations/pi/src/cli-guide.ts`: each plugin is loaded
 * by its own agent outside Corvi's module graph and cannot share an import with the others (see
 * this package's AGENTS.md), so the text is stated three times and `test/server/cliGuide.test.ts` pins
 * them equal. */
export const guideText = (changeId: string): string =>
  `This pane belongs to Corvi change ${changeId} (\`--change\` defaults to it). The \`corvi\` CLI is the change's control plane: \`corvi change\`, \`corvi action\`, and \`corvi subagent\` each print their own usage.`;

/** What the `SessionStart` hook prints: the guide as additional context inside Corvi, and nothing
 * outside, so a Claude session elsewhere is unchanged. */
export const sessionStartOutput = (env: Record<string, string | undefined>): string | undefined => {
  const changeId = env.CORVI_CHANGE_ID;
  if (changeId === undefined || changeId === "") return undefined;
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: guideText(changeId) },
  });
};
