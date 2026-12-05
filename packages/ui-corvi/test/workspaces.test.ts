/** Which workspace a change belongs to, as the change lists group them. */
import { expect, test } from "bun:test";

test("a change belongs to the context it was made in, and older ones to the first", async () => {
  const { inWorkspace, workspaceOf, ALL } = await import("../src/workspace/client/workspaces.ts");
  const workspaces = [
    { id: "client", name: "Acme" },
    { id: "personal", name: "Personal" },
  ];
  const change = (id: string, workspace?: string): { id: string; workspace?: string } => ({ id, workspace });
  const all = [change("PROJ-1", "client"), change("CORVI-1", "personal"), change("OLD-1")];
  // No workspace: it belongs to the first one, the default when there is only one place for
  // the work.
  expect(workspaceOf(change("OLD-1"), workspaces)).toBe("client");
  expect(workspaceOf(change("CORVI-1", "personal"), workspaces)).toBe("personal");
  expect(inWorkspace(all, "client", workspaces).map((c) => c.id)).toEqual(["PROJ-1", "OLD-1"]);
  expect(inWorkspace(all, "personal", workspaces).map((c) => c.id)).toEqual(["CORVI-1"]);
  // Everything, whichever context it belongs to: a filter rather than a workspace.
  expect(inWorkspace(all, ALL, workspaces).map((c) => c.id)).toEqual(["PROJ-1", "CORVI-1", "OLD-1"]);
  // Nothing configured: one context, and it holds everything.
  expect(inWorkspace(all, ALL, []).length).toBe(3);
});
