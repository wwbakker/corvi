import { paneRoleOf } from "@corvi/contracts/pane-role";
import { SUBAGENT_AWAIT_MAX_WAIT_SECONDS } from "@corvi/contracts/subagents";
import { expect, test } from "bun:test";

import {
  CORVI_MCP_SERVER,
  CORVI_MCP_TIMEOUT_MS,
  corviMcpEnvironment,
  opencodeConfigContent,
  opencodeModelEnvironment,
} from "@corvi/agents/node";

import { changeOwner, orchestratorOwner } from "../src/terminals/server/owner.ts";
import { paneEnv } from "../src/terminals/server/window-env.ts";

/**
 * A pane's environment carries Corvi's MCP server for opencode as an inline config layer, started
 * with the pane's change, so `opencode` typed into any Corvi pane has Corvi's tools.
 */
test("a pane's environment registers corvi mcp for opencode, with the pane's change", () => {
  const env = paneEnv(changeOwner("PROJ-1"), "/changes/PROJ-1");
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as {
    mcp: Record<string, { type: string; command: string[]; environment: Record<string, string> }>;
  };
  expect(config.mcp.corvi).toMatchObject({ type: "local", command: ["corvi", "mcp"] });
  expect(config.mcp.corvi!.environment.CORVI_CHANGE_ID).toBe("PROJ-1");
  // The CLI the server runs is the checkout's, first on the pane's PATH.
  expect(env.PATH!.split(":")[0]!.endsWith("apps/cli-and-mcp/bin")).toBe(true);
});

test("a window's own variables reach opencode's copy of the environment too", () => {
  // opencode starts `corvi mcp` with the environment its config names, not the pane's: a variable
  // merged in after that config was written would never reach Corvi's tools there.
  const env = paneEnv(changeOwner("PROJ-1"), "/changes/PROJ-1", {
    CORVI_SUBAGENT_ID: "sub-1",
    CORVI_QUESTIONS: "corvi",
    OWN: "1",
  });
  expect(env.CORVI_SUBAGENT_ID).toBe("sub-1");
  expect(env.OWN).toBe("1");
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as {
    mcp: Record<string, { environment: Record<string, string> }>;
  };
  expect(config.mcp.corvi!.environment.CORVI_SUBAGENT_ID).toBe("sub-1");
  expect(config.mcp.corvi!.environment.CORVI_QUESTIONS).toBe("corvi");
  expect(config.mcp.corvi!.environment.OWN).toBeUndefined();
});

test("an orchestrator's pane names its workspace and no change", () => {
  const env = paneEnv(orchestratorOwner("personal"), "/data/workspaces/personal/orchestrator");
  expect(env.CORVI_ORCHESTRATOR_WORKSPACE).toBe("personal");
  expect(env.CORVI_CHANGE_ID).toBeUndefined();
  expect(env.CORVI_CHANGE_DIR).toBeUndefined();
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as {
    mcp: Record<string, { environment: Record<string, string> }>;
  };
  expect(config.mcp.corvi!.environment.CORVI_ORCHESTRATOR_WORKSPACE).toBe("personal");
});

test("a pane's opencode config layer adds Corvi's MCP server and keeps the user's own", () => {
  const environment = { CORVI_CHANGE_ID: "PROJ-1" };
  const fresh = JSON.parse(opencodeConfigContent(undefined, environment)!) as {
    mcp: Record<string, unknown>;
  };
  expect(fresh.mcp[CORVI_MCP_SERVER]).toEqual({
    type: "local",
    command: ["corvi", "mcp"],
    environment,
    enabled: true,
    timeout: CORVI_MCP_TIMEOUT_MS,
    codemode: false,
  });
  // Past the longest await: opencode does not extend a call on progress.
  expect(CORVI_MCP_TIMEOUT_MS).toBeGreaterThan(SUBAGENT_AWAIT_MAX_WAIT_SECONDS * 1000);
  const merged = JSON.parse(
    opencodeConfigContent(JSON.stringify({ model: "x/y", mcp: { mine: { type: "remote" } } }), environment)!,
  ) as { model: string; mcp: Record<string, unknown> };
  expect(merged.model).toBe("x/y");
  expect(Object.keys(merged.mcp).sort()).toEqual([CORVI_MCP_SERVER, "mine"]);
  // A value that is not a JSON object is the user's, untouched.
  expect(opencodeConfigContent("not json", environment)).toBe("not json");
  expect(opencodeConfigContent("[1]", environment)).toBe("[1]");
  // An mcp section that is not an object is replaced, not spread.
  const fromArray = JSON.parse(opencodeConfigContent(JSON.stringify({ mcp: [] }), environment)!) as {
    mcp: Record<string, unknown>;
  };
  expect(Object.keys(fromArray.mcp)).toEqual([CORVI_MCP_SERVER]);
});

test("opencode loses its own question tool where questions go through Corvi, except in a subagent", () => {
  const permissionOf = (existing: unknown, environment: Record<string, string>): unknown =>
    (JSON.parse(opencodeConfigContent(JSON.stringify(existing), environment)!) as { permission?: unknown })
      .permission;
  const corvi = { CORVI_QUESTIONS: "corvi" };
  expect(permissionOf({}, corvi)).toEqual({ question: "deny" });
  expect(permissionOf({ permission: { bash: "ask", question: "allow" } }, corvi)).toEqual({
    bash: "ask",
    question: "deny",
  });
  expect(permissionOf({ permission: "ask" }, corvi)).toEqual({ "*": "ask", question: "deny" });
  expect(permissionOf({}, {})).toBeUndefined();
  expect(permissionOf({}, { ...corvi, CORVI_SUBAGENT_ID: "sub-1" })).toBeUndefined();
});

test("an opencode window's model joins the config layer it already had", () => {
  expect(opencodeModelEnvironment(undefined, "zai/glm-5.3")).toEqual({
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: "zai/glm-5.3" }),
  });
  const own = opencodeModelEnvironment(JSON.stringify({ theme: "x", model: "a/b" }), "zai/glm-5.3");
  expect(JSON.parse(own.OPENCODE_CONFIG_CONTENT!)).toEqual({ theme: "x", model: "zai/glm-5.3" });
  // A value that is not a JSON object is the user's, untouched.
  expect(opencodeModelEnvironment("not json", "zai/glm-5.3")).toEqual({});
});

test("opencode is denied its own subagents where the pane delegates to Corvi's or to none", () => {
  const DENIED = { action: "subagent", resource: "*", effect: "deny" };
  const permissions = (own: Record<string, string>): unknown =>
    (
      JSON.parse(paneEnv(changeOwner("PROJ-1"), "/changes/PROJ-1", own).OPENCODE_CONFIG_CONTENT!) as {
        permissions?: unknown;
      }
    ).permissions;
  const mine = { action: "shell", resource: "*", effect: "ask" };
  const existing = JSON.stringify({ permissions: [mine] });
  for (const subagents of ["corvi", "none"]) {
    expect(permissions({ CORVI_SUBAGENTS: subagents, OPENCODE_CONFIG_CONTENT: "" })).toEqual([DENIED]);
    // After the rules already there: the last one that matches counts.
    expect(permissions({ CORVI_SUBAGENTS: subagents, OPENCODE_CONFIG_CONTENT: existing })).toEqual([
      mine,
      DENIED,
    ]);
  }
  expect(permissions({ CORVI_SUBAGENTS: "harness", OPENCODE_CONFIG_CONTENT: existing })).toEqual([mine]);
  // A subagent's pane, and one whose workflow says nothing.
  expect(permissions({ CORVI_SUBAGENT_ID: "sub-1", OPENCODE_CONFIG_CONTENT: "" })).toBeUndefined();
  // Permissions that are not a list are the user's, untouched.
  const odd = JSON.stringify({ permissions: { shell: "ask" } });
  expect(permissions({ CORVI_SUBAGENTS: "none", OPENCODE_CONFIG_CONTENT: odd })).toEqual({ shell: "ask" });
});

test("corvi mcp is started with Corvi's variables and the state root, only those that are set", () => {
  expect(
    corviMcpEnvironment({
      CORVI_CHANGE_ID: "PROJ-1",
      CORVI_URL: "",
      XDG_STATE_HOME: "/state",
      HOME: "/home/me",
      PATH: "/bin",
    }),
  ).toEqual({ CORVI_CHANGE_ID: "PROJ-1", XDG_STATE_HOME: "/state" });
});

/** What the server writes into a pane is what everything inside it reads back as the pane's role. */
test("a pane's environment reads back as its owner's role", () => {
  for (const owner of [changeOwner("PROJ-1"), orchestratorOwner("personal")]) {
    expect(paneRoleOf(paneEnv(owner, "/somewhere"))).toEqual(owner);
  }
});
