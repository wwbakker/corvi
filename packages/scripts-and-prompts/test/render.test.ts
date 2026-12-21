import { expect, test } from "bun:test";

import { renderTemplate, shellQuote } from "../src/render.ts";

const facts = {
  id: "PROJ-1",
  title: "It's a title",
  branch: "PROJ-1-title",
  plan: "/home/me/corvi/changes/PROJ-1/PLAN.md",
  state: "Ideation",
  dir: "/home/me/corvi/changes/PROJ-1",
  repos: ["orders-api", "billing"],
};

test("every placeholder fills with the change's facts", () => {
  const out = renderTemplate("{id} | {title} | {branch} | {plan} | {state} | {dir} | {repos}", facts, "text");
  expect(out).toBe(
    "PROJ-1 | It's a title | PROJ-1-title | /home/me/corvi/changes/PROJ-1/PLAN.md | Ideation | /home/me/corvi/changes/PROJ-1 | orders-api, billing",
  );
});

test("a placeholder typo leaves no hole: title falls back to branch then id, state to its phase", () => {
  expect(renderTemplate("{title}", { ...facts, title: undefined }, "text")).toBe("PROJ-1-title");
  expect(renderTemplate("{title}", { ...facts, title: undefined, branch: undefined }, "text")).toBe("PROJ-1");
  expect(renderTemplate("{state}", { ...facts, state: undefined }, "text")).toBe("Implementation");
  expect(renderTemplate("{repos}", { ...facts, repos: undefined }, "text")).toBe("");
});

test("{checkout} is the checkout a repository's script or prompt came from, else the change's directory", () => {
  const checkout = "/home/me/corvi/changes/PROJ-1/my clone";
  expect(renderTemplate("cd {checkout}", { ...facts, checkout }, "shell")).toBe(`cd '${checkout}'`);
  expect(renderTemplate("cd {checkout}", facts, "text")).toBe("cd /home/me/corvi/changes/PROJ-1");
  expect(renderTemplate("cd {checkout}", { ...facts, dir: undefined }, "text")).toBe("cd ");
});

test("a command gets the values shell-escaped; a prompt gets them as written", () => {
  const template = "echo {title}";
  expect(renderTemplate(template, facts, "text")).toBe("echo It's a title");
  expect(renderTemplate(template, facts, "shell")).toBe("echo 'It'\\''s a title'");
});

test("shell quoting survives whatever a Jira title contains", () => {
  expect(shellQuote("plain")).toBe("'plain'");
  expect(shellQuote("it's $(rm -rf /)")).toBe("'it'\\''s $(rm -rf /)'");
});

test("{prompt} substitutes the caller's task", () => {
  expect(renderTemplate("Do this: {prompt}", { ...facts, prompt: "review the diff" }, "text")).toBe(
    "Do this: review the diff",
  );
});

test("a task containing {id} is not re-expanded: {prompt} is applied last", () => {
  expect(renderTemplate("{prompt}", { ...facts, prompt: "look at {id}" }, "text")).toBe("look at {id}");
});

test("a facts object without prompt leaves a literal {prompt}", () => {
  expect(renderTemplate("Do this: {prompt}", facts, "text")).toBe("Do this: {prompt}");
});

test("a task's dollar sequences stay literal, not replacement patterns", () => {
  const task = "$& $$ $' $`";
  expect(renderTemplate("{prompt}", { ...facts, prompt: task }, "text")).toBe(task);
});

test("a prompt in shell mode is shell-quoted", () => {
  expect(renderTemplate("echo {prompt}", { ...facts, prompt: "it's here" }, "shell")).toBe(
    "echo 'it'\\''s here'",
  );
});
