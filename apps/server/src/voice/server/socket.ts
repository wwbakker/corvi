/** The socket a client dictates through (`@corvi/contracts/voice` says what goes over it). */
import { VOICE_STOP, type VoiceMessageDto } from "@corvi/contracts/voice";

import type { ServerWebSocket } from "../../capabilities/serve.ts";
import { type Dictation, startDictation } from "./dictation.ts";

export type VoiceSocket = { readonly voice: true; dictation?: Dictation };

export const isVoiceSocket = (data: unknown): data is VoiceSocket =>
  typeof data === "object" && data !== null && "voice" in data;

/** One at a time, because each loads a model of its own. The newest wins: the one before it can be a
 * phone that lost its connection and began again. */
let current: ServerWebSocket<VoiceSocket> | undefined;

const send = (socket: ServerWebSocket<VoiceSocket>, message: VoiceMessageDto): void =>
  socket.send(JSON.stringify(message));

const release = (socket: ServerWebSocket<VoiceSocket>): void => {
  socket.data.dictation?.cancel();
  delete socket.data.dictation;
  if (current === socket) current = undefined;
};

export const voiceSockets = {
  open: (socket: ServerWebSocket<VoiceSocket>): void => {
    if (current !== undefined) {
      const before = current;
      release(before);
      try {
        send(before, { error: "Another recording was started." });
        before.close();
      } catch {
        // Its connection was gone already.
      }
    }
    current = socket;
    socket.data.dictation = startDictation(
      (message) => send(socket, message),
      () => {
        release(socket);
        socket.close();
      },
    );
  },
  message: (socket: ServerWebSocket<VoiceSocket>, message: string | Uint8Array): void => {
    if (typeof message !== "string") socket.data.dictation?.hear(message);
    else if (message === VOICE_STOP) socket.data.dictation?.stop();
  },
  close: release,
};

/** End the recording that is going on, for the server's shutdown: its program would go on without it. */
export const closeVoice = (): void => {
  if (current !== undefined) release(current);
};
