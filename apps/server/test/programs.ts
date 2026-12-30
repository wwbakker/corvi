/** Building the programs in Blood, and using them as others would. */
import { connect } from "node:net";
import { fileURLToPath } from "node:url";

export const BUILD = fileURLToPath(new URL("../src/build.ts", import.meta.url));

export const run = async (
  command: readonly string[],
  input = "",
): Promise<{ readonly code: number; readonly out: string; readonly error: string }> => {
  const child = Bun.spawn([...command], { stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
  const [out, error, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out, error };
};

export const build = async (main: string, path: string): Promise<void> => {
  const built = await run([process.execPath, BUILD, "--program", main, path]);
  if (built.code !== 0) throw new Error(built.out + built.error);
};

/** The first line that a server says to these bytes, or nothing when it closes without one. */
export const firstLine = (port: number, bytes: string | Uint8Array): Promise<string> =>
  new Promise((resolve) => {
    let said = "";
    const socket = connect(port, "127.0.0.1", () => socket.write(bytes));
    socket.on("data", (data) => {
      said += data.toString("latin1");
      if (said.includes("\r\n\r\n")) socket.destroy();
    });
    socket.on("error", () => undefined);
    socket.on("close", () => resolve(said.split("\r\n")[0] ?? ""));
  });

/** All that a server says to these bytes until it closes. With `end`, the client says at once that it is done. */
export const allOf = (port: number, bytes: string | Uint8Array, end = false): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const said: Buffer[] = [];
    const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true }, () =>
      end ? socket.end(bytes) : socket.write(bytes),
    );
    socket.setTimeout(10_000, () => {
      socket.destroy();
      reject(new Error(`still open after ${Buffer.concat(said).length} bytes`));
    });
    socket.on("data", (data: Buffer) => said.push(data));
    socket.on("end", () => {
      socket.destroy();
      resolve(Buffer.concat(said));
    });
    socket.on("error", reject);
  });
