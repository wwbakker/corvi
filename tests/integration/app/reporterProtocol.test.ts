import { test, expect } from "bun:test";

import { firstSentence as piSentence } from "../../../integrations/pi/src/agent-state.ts";
import { firstSentence as opencodeSentence } from "../../../integrations/opencode/src/agent-state.ts";
import { firstSentence as claudeSentence } from "../../../integrations/claude/src/agent-state.ts";
import { firstSentence as antigravitySentence } from "../../../integrations/antigravity/src/agent-state.ts";

/**
 * The protocol piece every reporter states for itself — the message's first-sentence rule — is
 * stated four times on purpose: each extension is loaded by its own
 * agent outside Corvi's module graph and they import nothing from each other (each package's
 * AGENTS.md). This test is what keeps the four statements one statement.
 */
test("the pi, opencode, claude and antigravity reporters cut a message to the same first sentence", () => {
  const samples = [
    "  Done.\nThe tests pass.",
    "No sentence end at all",
    "Is it? Yes!",
    `${"word ".repeat(60)}end.`,
    "",
  ];
  for (const sample of samples) {
    expect(opencodeSentence(sample)).toBe(piSentence(sample));
    expect(claudeSentence(sample)).toBe(piSentence(sample));
    expect(antigravitySentence(sample)).toBe(piSentence(sample));
  }
  expect(claudeSentence(`${"x".repeat(300)}`, 50)).toBe(piSentence(`${"x".repeat(300)}`, 50));
});
