/** Speech to text on the server's machine: a client sends what it records and hears the words while
 * they are spoken.
 *
 * `/api/voice/socket` takes the sound as binary frames (16 kHz mono, signed 16-bit little-endian) and
 * then `VOICE_STOP` as text. It answers with `VoiceMessage`s, and closes after the last one. A client
 * that closes the socket has cancelled. A machine that is not set up for it refuses the socket with a 409,
 * whose `error` says what to do. */
import { Schema } from "effect";

/** The text frame that ends a recording: what was sent before it is all there is. */
export const VOICE_STOP = "stop";

export const VOICE_BYTES_PER_SECOND = 16_000 * 2;
/** A recording ends here by itself, and its text comes as when the client stopped it. */
export const VOICE_MAX_SECONDS = 5 * 60;

/** Everything said so far, which a later message can still correct; with `done` the text itself, empty
 * when nothing was heard. Or why there will be none: a sentence for the user. */
export const VoiceMessageSchema = Schema.Union([
  Schema.Struct({ text: Schema.String, done: Schema.Boolean }),
  Schema.Struct({ error: Schema.String }),
]);
export type VoiceMessageDto = typeof VoiceMessageSchema.Type;
