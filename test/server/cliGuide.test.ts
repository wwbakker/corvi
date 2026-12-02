import { test, expect } from "bun:test";

import { guideText as piGuide } from "../../integrations/pi/src/cli-guide.ts";
import { guideText as opencodeGuide } from "../../integrations/opencode/src/cli-guide.ts";
import { guideText as claudeGuide } from "../../integrations/claude/src/cli-guide.ts";
import { firstSentence as piSentence } from "../../integrations/pi/src/agent-state.ts";
import { firstSentence as opencodeSentence } from "../../integrations/opencode/src/agent-state.ts";
import { firstSentence as claudeSentence } from "../../integrations/claude/src/agent-state.ts";

/**
 * The protocol pieces every reporter states for itself — the CLI guide text and the message's
 * first-sentence rule — are stated three times on purpose: each extension is loaded by its own
 * agent outside Corvi's module graph and they import nothing from each other (each package's
 * AGENTS.md). These tests are what keep the three statements one statement.
 */
test("the pi, opencode and claude guides say the same thing", () => {
  expect(opencodeGuide("PROJ-1")).toBe(piGuide("PROJ-1"));
  expect(claudeGuide("PROJ-1")).toBe(piGuide("PROJ-1"));
  expect(piGuide("PROJ-1")).toContain("PROJ-1");
});

test("the pi, opencode and claude reporters cut a message to the same first sentence", () => {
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
  }
  expect(claudeSentence(`${"x".repeat(300)}`, 50)).toBe(piSentence(`${"x".repeat(300)}`, 50));
});
