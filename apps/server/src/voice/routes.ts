/** Speech to text for a client that records it: the phone. */
import { guard, json } from "../capabilities/web.ts";
import { voiceProblem } from "./server/dictation.ts";
import type { VoiceSocket } from "./server/socket.ts";

export const voiceRoutes = guard({
  // Refused before it opens, so that nobody talks to a machine that cannot listen.
  "/api/voice/socket": (req, srv) => {
    const problem = voiceProblem();
    if (problem !== undefined) return json({ error: problem }, 409);
    const data: VoiceSocket = { voice: true };
    return srv.upgrade(req, { data: data as never })
      ? undefined
      : new Response("this is a WebSocket", { status: 400 });
  },
});
