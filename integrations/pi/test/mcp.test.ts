import { expect, test } from "bun:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { MCP_SERVER, MCP_TIMEOUT_SECONDS, mcpRegistration, registerMcp } from "../src/mcp.ts";

/**
 * Corvi's MCP server in pi: registered by the extension inside a Corvi pane (so a profile's MCP
 * section cannot drop it), declared directly to the model, started with the pane's Corvi
 * variables, and absent outside Corvi.
 */
test("inside a Corvi pane the extension registers corvi mcp, direct, with the pane's variables", () => {
  const registered: [string, unknown][] = [];
  const pi = { registerMcpServer: (name: string, config: unknown) => registered.push([name, config]) };
  const env = { CORVI_CHANGE_ID: "PROJ-1", CORVI_LOG: "/state/log", XDG_STATE_HOME: "/state", HOME: "/h" };
  expect(registerMcp(pi as unknown as ExtensionAPI, env)).toBe(true);
  expect(registered).toEqual([
    [
      MCP_SERVER,
      {
        command: "corvi",
        args: ["mcp"],
        env: { CORVI_CHANGE_ID: "PROJ-1", CORVI_LOG: "/state/log", XDG_STATE_HOME: "/state" },
        exposure: "direct",
        timeout: MCP_TIMEOUT_SECONDS,
        description: "Corvi change PROJ-1: its record, subagents, scripts, prompts and configuration",
      },
    ],
  ]);
  // Past the 30 minutes an await tool call may wait (SUBAGENT_AWAIT_MAX_WAIT_SECONDS).
  expect(MCP_TIMEOUT_SECONDS).toBeGreaterThan(1800);
});

test("a pane without the subagent tool is not described as having subagents", () => {
  const description = (subagents: string): string | undefined =>
    mcpRegistration({ CORVI_CHANGE_ID: "PROJ-1", CORVI_SUBAGENTS: subagents })?.description;
  expect(description("corvi")).toContain("subagents");
  for (const subagents of ["harness", "none"]) {
    expect(description(subagents)).toBe(
      "Corvi change PROJ-1: its record, scripts, prompts and configuration",
    );
  }
});

test("outside a Corvi pane nothing is registered", () => {
  const registered: unknown[] = [];
  const pi = { registerMcpServer: (...args: unknown[]) => registered.push(args) };
  expect(registerMcp(pi as unknown as ExtensionAPI, {})).toBe(true);
  expect(registerMcp(pi as unknown as ExtensionAPI, { CORVI_CHANGE_ID: "" })).toBe(true);
  expect(registered).toEqual([]);
  expect(mcpRegistration({})).toBeUndefined();
});

test("a pi without registerMcpServer says so, so the extension can fall back", () => {
  expect(registerMcp({} as ExtensionAPI, { CORVI_CHANGE_ID: "PROJ-1" })).toBe(false);
});

test("the feedback orchestrator's pane names a project and no change, and registers corvi mcp too", () => {
  const registration = mcpRegistration({
    CORVI_ORCHESTRATOR_WORKSPACE: "personal",
    CORVI_ORCHESTRATOR_PROJECT: "notes",
    HOME: "/h",
  });
  expect(registration).toMatchObject({
    command: "corvi",
    args: ["mcp"],
    env: { CORVI_ORCHESTRATOR_WORKSPACE: "personal", CORVI_ORCHESTRATOR_PROJECT: "notes" },
  });
  expect(registration?.description).toContain(
    "feedback orchestrator of the project notes of the workspace personal",
  );
});
