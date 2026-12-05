/** What a drop or a paste onto the terminal becomes: the words pasted for paths, the question a
 * large upload asks, and the upload a clipboard image becomes. The server's side of an upload (where
 * it is stored) is pinned in `apps/server/test/terminalAttachments.test.ts`. */
import { describe, expect, test } from "bun:test";
import {
  clipboardFileName,
  clipboardPayload,
  formatBytes,
  largeUpload,
  pastedPaths,
  shellQuote,
  type TerminalUpload,
} from "../src/payload.ts";

describe("terminal drop and paste payloads", () => {
  test("a path is quoted only when the shell would split or expand it", () => {
    expect(shellQuote("/home/me/change/.attachments/shot.png")).toBe("/home/me/change/.attachments/shot.png");
    expect(shellQuote("/tmp/my shot.png")).toBe("'/tmp/my shot.png'");
    expect(shellQuote("/tmp/it's.png")).toBe(`'/tmp/it'\\''s.png'`);
    expect(shellQuote("/tmp/$HOME*.png")).toBe("'/tmp/$HOME*.png'");
  });

  test("several paths paste as words with a trailing space", () => {
    expect(pastedPaths(["/a/b.png", "/a/c d.png"])).toBe("/a/b.png '/a/c d.png' ");
    expect(pastedPaths([])).toBe("");
  });

  test("a large upload asks first, naming its size", () => {
    // Only the size is read: a stand-in saves allocating hundreds of megabytes.
    const upload = (name: string, size: number): TerminalUpload => ({ name, blob: { size } as Blob });
    const mb = 1024 * 1024;
    expect(largeUpload([upload("small.bin", 200 * mb)])).toBeUndefined();
    expect(largeUpload([upload("big.bin", 250 * mb)])).toEqual({ what: "big.bin", size: "250 MB" });
    expect(largeUpload([upload("a", 150 * mb), upload("b", 150 * mb)])).toEqual({
      what: "2 files",
      size: "300 MB",
    });
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(250 * 1024 * 1024)).toBe("250 MB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });

  test("a clipboard image is named by when it was pasted and its type", () => {
    const at = new Date(2026, 10, 25, 18, 30, 42);
    expect(clipboardFileName("image/png", at)).toBe("paste-20261125-183042.png");
    expect(clipboardFileName("image/jpeg", at)).toBe("paste-20261125-183042.jpg");
    expect(clipboardFileName("image/svg+xml", at)).toBe("paste-20261125-183042.svg");
    expect(clipboardFileName("weird", at)).toBe("paste-20261125-183042.bin");
  });

  const item = (parts: Record<string, Blob>): ClipboardItem =>
    ({
      types: Object.keys(parts),
      getType: async (type: string) => parts[type]!,
    }) as unknown as ClipboardItem;
  const clipboardWith = (items: readonly ClipboardItem[] | Error, text = ""): Clipboard =>
    ({
      read: async () => {
        if (items instanceof Error) throw items;
        return items;
      },
      readText: async () => text,
    }) as unknown as Clipboard;
  const now = (): Date => new Date(2026, 0, 2, 3, 4, 5);

  test("the clipboard's text wins over an image beside it", async () => {
    const both = clipboardWith([
      item({ "image/png": new Blob(["png"]) }),
      item({ "text/plain": new Blob(["hello"]) }),
    ]);
    expect(await clipboardPayload(both, now)).toEqual({ kind: "text", text: "hello" });
  });

  test("an image is taken in an image type, and a clipboard without one is not uploaded", async () => {
    const png = new Blob(["png"], { type: "image/png" });
    const offered = item({ "application/x-custom": new Blob(["?"]), "image/png": png });
    expect(await clipboardPayload(clipboardWith([offered]), now)).toEqual({
      kind: "files",
      files: [{ name: "paste-20260102-030405.png", blob: png }],
    });
    const copiedFile = item({ "x-special/gnome-copied-files": new Blob(["copy\nfile:///a"]) });
    expect(await clipboardPayload(clipboardWith([copiedFile]), now)).toEqual({ kind: "empty" });
  });

  test("an image alone on the clipboard becomes an upload", async () => {
    const image = new Blob(["png"], { type: "image/png" });
    const payload = await clipboardPayload(clipboardWith([item({ "image/png": image })]), now);
    expect(payload).toEqual({ kind: "files", files: [{ name: "paste-20260102-030405.png", blob: image }] });
  });

  test("a clipboard that refuses the rich read falls back to its text", async () => {
    expect(await clipboardPayload(clipboardWith(new Error("denied"), "plain"), now)).toEqual({
      kind: "text",
      text: "plain",
    });
    const textOnly = { readText: async () => "" } as unknown as Clipboard;
    expect(await clipboardPayload(textOnly, now)).toEqual({ kind: "empty" });
  });
});
