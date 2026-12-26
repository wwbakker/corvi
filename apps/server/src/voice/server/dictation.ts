/** One recording to text while it is spoken, by a `whisper-stream` process of its own
 * (`apps/server/whisper-stream`). Neither the sound nor the words are stored or logged. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { Option, Schema } from "effect";

import {
  VOICE_BYTES_PER_SECOND,
  VOICE_MAX_SECONDS,
  VoiceMessageSchema,
  type VoiceMessageDto,
} from "@corvi/contracts/voice";

import { voicePlaces } from "./places.ts";

/** The program needs seconds for its last look, also on a slow machine. */
const LAST_LOOK_MS = 60_000;
/** A phone sends sound all the time it records. One that stopped without a word lost its connection. */
const SILENT_CLIENT_MS = 30_000;
const MAX_BYTES = VOICE_MAX_SECONDS * VOICE_BYTES_PER_SECOND;

export type Dictation = {
  readonly hear: (sound: Uint8Array) => void;
  /** No more sound comes: the last text follows. */
  readonly stop: () => void;
  /** Nobody waits for the text any more. */
  readonly cancel: () => void;
};

/** Why this machine cannot do it, and what to do about that; undefined when it can. */
export const voiceProblem = (): string | undefined => {
  const { program, model } = voicePlaces();
  return existsSync(program) && existsSync(model)
    ? undefined
    : "Voice is not set up on your computer yet: run “bun run voice:setup” in Corvi's folder there.";
};

const messageOf = Schema.decodeUnknownOption(Schema.fromJsonString(VoiceMessageSchema));

/** `tell` hears every message, and `ended` that there are no more. Neither is called after `cancel`. */
export const startDictation = (tell: (message: VoiceMessageDto) => void, ended: () => void): Dictation => {
  const { program, model } = voicePlaces();
  const child = spawn(program, [model], { stdio: ["pipe", "pipe", "pipe"] });
  let received = 0;
  let stopped = false;
  let over = false;
  let problem = "";
  let timer: NodeJS.Timeout | undefined;

  const end = (last?: VoiceMessageDto): void => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    child.kill("SIGKILL");
    if (last !== undefined) tell(last);
    ended();
  };
  const endAfter = (milliseconds: number, error: string): void => {
    clearTimeout(timer);
    timer = setTimeout(() => end({ error }), milliseconds);
  };
  const stop = (): void => {
    if (stopped || over) return;
    stopped = true;
    child.stdin.end();
    endAfter(LAST_LOOK_MS, "Turning your speech into text took too long.");
  };
  const waitForSound = (): void => endAfter(SILENT_CLIENT_MS, "No sound came in for a while.");

  // Written to after the program failed: how it exits says what is wrong.
  child.stdin.on("error", () => undefined);
  child.stderr.on("data", (text: Buffer) => {
    problem = text.toString().trim().split("\n").at(-1) || problem;
  });
  child.once("error", (error) => end({ error: `Voice could not start: ${error.message}` }));
  child.once("close", (code) =>
    end({
      error: problem === "" ? `Voice stopped by itself (${code ?? "killed"}).` : `Voice failed: ${problem}`,
    }),
  );
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = Option.getOrUndefined(messageOf(line));
    if (message === undefined || over) return;
    if ("done" in message && message.done) end(message);
    else tell(message);
  });
  waitForSound();

  return {
    hear: (sound) => {
      if (stopped || over) return;
      child.stdin.write(sound.subarray(0, MAX_BYTES - received));
      received += sound.byteLength;
      if (received >= MAX_BYTES) stop();
      else waitForSound();
    },
    stop,
    cancel: () => {
      over = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
    },
  };
};
