import { createServer } from "node:net";

/** The ports `reservePort` picks from: below the range the OS assigns from when a socket asks for
 * port 0 (32768 and up on Linux, 49152 and up on macOS, by default). */
const RESERVED_PORTS = { first: 20_000, last: 32_767 } as const;

const reservedPorts = new Set<number>();

/** Whether a port can be bound now. Only a taken port is a "no"; any other failure is the caller's
 * to see. */
const canBind = (port: number): Promise<boolean> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(false) : reject(error),
    );
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

/** A port nothing listens on now, for a test to bind later. It is not held, but it is outside the
 * range the OS assigns from by default: a port from `listen(0)`, once closed, can be handed to the
 * next `listen(0)`, and then a remote that should be down is the test's own server. Never the same
 * port twice in one process. */
export const reservePort = async (): Promise<number> => {
  const { first, last } = RESERVED_PORTS;
  for (let attempt = 0; attempt < 100; attempt++) {
    const port = first + Math.floor(Math.random() * (last - first + 1));
    if (reservedPorts.has(port) || !(await canBind(port))) continue;
    reservedPorts.add(port);
    return port;
  }
  throw new Error(`no free port found between ${first} and ${last}`);
};
