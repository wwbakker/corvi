import { paneRoleOf } from "@corvi/contracts/pane-role";
import { expect, test } from "bun:test";

import { corviMcpEnvironment } from "@corvi/agents/node";

import { changeOwner, orchestratorOwner } from "../src/terminals/server/owner.ts";
import { LOCAL_WORKER, WorkerId } from "@corvi/contracts/runners";
import { paneEnv, paneEnvironment, SKILLS_DIR_VARIABLE } from "../src/terminals/server/window-env.ts";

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

test("a pane tells pi it draws kitty graphics, unless the window chose a protocol", () => {
  // pi cannot detect the page as a kitty-graphics terminal: its implementation says so for it.
  expect(paneEnv(changeOwner("PROJ-1"), "/changes/PROJ-1").PI_IMAGE_PROTOCOL).toBe("kitty");
  expect(
    paneEnv(changeOwner("PROJ-1"), "/changes/PROJ-1", { PI_IMAGE_PROTOCOL: "none" }).PI_IMAGE_PROTOCOL,
  ).toBe("none");
});

test("a pane's skills folder reaches claude as a plugin and opencode as a skill path", () => {
  const env = paneEnv(changeOwner("PROJ-1"), "/changes/PROJ-1", {
    [SKILLS_DIR_VARIABLE]: "/state/skills/abc",
  });
  expect(env[SKILLS_DIR_VARIABLE]).toBe("/state/skills/abc");
  expect((env.CLAUDE_CODE_PLUGIN_DIRS ?? "").split(":")).toContain("/state/skills/abc");
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as { skills?: readonly string[] };
  expect(config.skills).toEqual(["/state/skills/abc/skills"]);
  // A pane without one names none.
  const without = paneEnv(changeOwner("PROJ-1"), "/changes/PROJ-1");
  expect((JSON.parse(without.OPENCODE_CONFIG_CONTENT!) as { skills?: unknown }).skills).toBeUndefined();
  expect((without.CLAUDE_CODE_PLUGIN_DIRS ?? "").split(":")).not.toContain("/state/skills/abc");
});

test("the local worker is told the whole environment; another only what Corvi changes in its own", () => {
  const owner = changeOwner("PROJ-1");
  const local = paneEnvironment(LOCAL_WORKER, owner, "/changes/PROJ-1", { OWN: "1" });
  expect(local).toEqual({ inherit: false, set: paneEnv(owner, "/changes/PROJ-1", { OWN: "1" }) });

  const other = paneEnvironment(WorkerId.make("mac-studio"), owner, "/changes/PROJ-1", { OWN: "1" });
  expect(other.inherit).toBe(true);
  // Corvi's own, the window's, and each harness's pane variables.
  expect(other.set.CORVI_CHANGE_ID).toBe("PROJ-1");
  expect(other.set.OWN).toBe("1");
  expect(other.set.OPENCODE_CONFIG_CONTENT).toBeDefined();
  // Nothing of this machine's: its PATH and home are the server's, not that worker's.
  expect(other.set.PATH).toBeUndefined();
  expect(other.set.HOME).toBeUndefined();
  // What Corvi takes out is taken out there too, whatever that worker's own environment holds.
  expect(other.unset).toEqual(expect.arrayContaining(["TMUX", "TMUX_PANE"]));
  for (const name of other.unset ?? []) expect(local.set[name]).toBeUndefined();
  // Built over nothing, not over this machine's environment: every name it sets is one Corvi
  // sets here too, and this machine's PATH is in none of them. (Paths into Corvi's own checkout
  // and state are, and are rewritten for the worker when a session is opened there.)
  for (const name of Object.keys(other.set)) expect(Object.keys(local.set)).toContain(name);
  for (const value of Object.values(other.set)) expect(value).not.toContain(process.env.PATH ?? "\0");
});
