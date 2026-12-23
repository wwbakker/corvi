import { expect, test } from "bun:test";
import type { ContainerVariablesDto, SetContainerVariableDto } from "@corvi/contracts/config";
import type { BuiltImagesDto } from "@corvi/contracts/runners";
import { budget, until } from "@corvi/test-support/wait";
import { fakeConfigFiles } from "./page/configFiles.ts";
import { openConfigFile } from "./page/configuration.ts";
import { usePageHarness } from "./page/harness.ts";

/** What a container profile needs beside its file, on its page: values for the variables it names, and
 * building its image again. */
const { usable, open } = await usePageHarness("container-profile-use");

const NODE = "---\nlabel: Node\nenv: [NPM_TOKEN, SHARED]\n---\nFROM node:24-bookworm-slim\n";

test.skipIf(!usable)(
  "a profile's variables are given values that are never shown, and its image is built again",
  async () => {
    let set: ContainerVariablesDto = { own: [], shared: ["SHARED"] };
    const asked: SetContainerVariableDto[] = [];
    const removed: unknown[] = [];
    const images = (): BuiltImagesDto => ({
      images:
        removed.length > 0
          ? []
          : [
              {
                tag: "corvi-environment:abc",
                size: "1.2 GB",
                created: "2 days ago",
                inUse: false,
                profiles: [{ key: "workspace:containers/node", label: "Node" }],
              },
            ],
    });
    const files = fakeConfigFiles({
      workspaces: { default: [["containers/node.container.md", NODE]] },
    });
    const page = await open("/configuration", {
      handle: (request) => {
        if (request.path === "/api/container-variables") {
          if (request.method === "PUT") {
            const body = request.body as SetContainerVariableDto;
            asked.push(body);
            set = { ...set, own: body.value === undefined ? [] : [body.name] };
          }
          return set;
        }
        if (request.path === "/api/container-images") return images();
        if (request.path === "/api/container-images/remove") {
          removed.push(request.body);
          return { removed: ["corvi-environment:abc"], failed: [] };
        }
        return files.handle(request);
      },
    });
    await openConfigFile(page, "default/containers/node.container.md");
    const token = page.getByLabel("value of NPM_TOKEN", { exact: true });
    await token.waitFor({ timeout: budget(10_000) });
    await until(async () => token.getAttribute("placeholder"), "no value");
    expect(await page.getByLabel("value of SHARED", { exact: true }).getAttribute("placeholder")).toBe(
      "set for every workspace",
    );
    await token.fill("s3cret");
    await token.press("Enter");
    await until(async () => token.getAttribute("placeholder"), "set");
    expect(await token.inputValue()).toBe("");
    await page.getByRole("button", { name: "Forget the value of NPM_TOKEN" }).click();
    await until(async () => token.getAttribute("placeholder"), "no value");
    expect(asked).toEqual([
      { workspace: "default", name: "NPM_TOKEN", value: "s3cret" },
      { workspace: "default", name: "NPM_TOKEN" },
    ]);

    await page.getByText("Built 2 days ago, 1.2 GB").waitFor();
    await page.getByRole("button", { name: "Rebuild its image" }).click();
    await page.getByText("The next container builds it from the start.").waitFor();
    expect(removed).toEqual([{ tag: "corvi-environment:abc" }]);
  },
  60_000,
);

test.skipIf(!usable)(
  "an image that cannot be looked for is not said to be built again",
  async () => {
    let looks = 0;
    const files = fakeConfigFiles({
      workspaces: {
        default: [
          ["containers/node.container.md", NODE],
          ["containers/ready.container.md", "---\nlabel: Ready\nimage: node:24\nenv: [TOKEN]\n---\n"],
        ],
      },
    });
    const page = await open("/configuration", {
      handle: (request) => {
        if (request.path === "/api/container-variables") return { own: [], shared: [] };
        if (request.path === "/api/container-images" && request.method === "GET") looks += 1;
        if (request.path === "/api/container-images")
          return request.method === "GET"
            ? { images: [], problem: "Not known yet.", stopped: true }
            : { images: [], problem: "No container runtime answers." };
        return files.handle(request);
      },
    });
    await openConfigFile(page, "default/containers/node.container.md");
    await page.getByRole("button", { name: "Rebuild its image" }).click({ timeout: budget(10_000) });
    await page.getByText("No container runtime answers.").waitFor({ timeout: budget(10_000) });
    expect(await page.getByText("The next container builds it").count()).toBe(0);
    // One that only names an image has none that Corvi builds, so none is asked about.
    const before = looks;
    await openConfigFile(page, "default/containers/ready.container.md");
    await page.getByLabel("value of TOKEN", { exact: true }).waitFor({ timeout: budget(10_000) });
    expect(await page.getByRole("button", { name: "Rebuild its image" }).count()).toBe(0);
    expect(looks).toBe(before);
  },
  60_000,
);
