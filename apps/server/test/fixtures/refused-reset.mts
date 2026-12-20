/**
 * A refused upgrade whose client resets before the refusal is written, run on Node (`./on-node.mts`
 * says why): the write then fails with `write ECONNRESET`, which the server's socket handlers must
 * catch.
 */
import { serve } from "../../src/capabilities/serve.ts";
import { askForSocket, onNode } from "./on-node.mts";

await onNode("refused-reset", async (step) => {
  const routed = Promise.withResolvers<void>();
  const reset = Promise.withResolvers<void>();
  const bodyRead = Promise.withResolvers<void>();
  const server = await serve({
    port: 0,
    routes: {
      "/refused": async () => {
        routed.resolve();
        // Answer once the client has reset, but not once the server has noticed: the write must
        // meet the reset rather than a socket the server already closed.
        await reset.promise;
        const body = new ReadableStream<Uint8Array>({
          pull: (controller) => {
            controller.enqueue(new TextEncoder().encode("no"));
            controller.close();
            bodyRead.resolve();
          },
        });
        return new Response(body, { status: 500 });
      },
      "/ping": () => new Response("pong"),
    },
  });
  const socket = askForSocket(server.port, "/refused", { key: true });
  step("waiting for the route");
  await routed.promise;
  // RST, not a clean FIN.
  socket.resetAndDestroy();
  reset.resolve();
  step("waiting for the refusal's body to be read");
  await bodyRead.promise;
  return server;
});
