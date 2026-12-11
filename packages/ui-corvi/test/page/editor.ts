import type { Locator } from "playwright";

/**
 * Driving the Markdown source editor (`packages/ui-corvi/src/editor/client/CodeEditor.tsx`) through a
 * page: what it shows and how a person types into it. CodeMirror renders the visible lines and
 * re-measures after layout, so a read waits for the rendered text to settle — a test asserts
 * what a person would see, characters and all.
 */

/** The editor's text as shown — the document's lines, joined as the document joins them — or ""
 * while the placeholder stands in for an empty document. */
export const editorText = async (editor: Locator): Promise<string> => {
  const read = (): Promise<string> =>
    editor.evaluate((el) =>
      el.querySelector(".cm-placeholder")
        ? ""
        : [...el.querySelectorAll(".cm-line")].map((line) => line.textContent ?? "").join("\n"),
    );
  let text = await read();
  for (let attempt = 0; attempt < 20; attempt++) {
    await editor.page().waitForTimeout(50);
    const next = await read();
    if (next === text) return next;
    text = next;
  }
  return text;
};

/** Wait for the editor to hold its document. First CodeMirror itself — the editor is built a
 * frame after its frame is on the page, and until then there is no placeholder either — then
 * the placeholder gone, which it draws while the document is still empty. It assumes what every
 * caller has: a document that is not empty (an empty one keeps its placeholder, and this waits
 * out the test), the editor on its Text view rather than a file's Form, and a `placeholder` set
 * on the editor (without one, the second wait passes while the document is still loading). */
export const editorLoaded = async (editor: Locator): Promise<void> => {
  await editor.locator(".cm-line").first().waitFor();
  await editor.locator(".cm-placeholder").first().waitFor({ state: "detached" });
};

/** Replace the editor's text the way a person would: select everything, then type over it. */
export const fillEditor = async (editor: Locator, text: string): Promise<void> => {
  await editor.locator(".cm-content").click();
  await editor.page().keyboard.press("ControlOrMeta+a");
  await editor.page().keyboard.type(text);
};
