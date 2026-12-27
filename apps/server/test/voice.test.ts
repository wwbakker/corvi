import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { WebSocket } from "ws";

import {
  VOICE_BYTES_PER_SECOND,
  VOICE_MAX_SECONDS,
  VOICE_STOP,
  type VoiceMessageDto,
} from "@corvi/contracts/voice";

import { serve, type Serving } from "../src/capabilities/serve.ts";
import { voiceRoutes } from "../src/voice/routes.ts";
import { voicePlaces } from "../src/voice/server/places.ts";
import { closeVoice, type VoiceSocket, voiceSockets } from "../src/voice/server/socket.ts";
import { testTempDir, waitFor } from "./helpers.ts";

/** Speech to text over its socket. The program is a stand-in that says how much sound it got: what
 * the real one hears is its own tests' (`apps/server/whisper-stream`). */
let server: Serving;
const dataBefore = process.env.XDG_DATA_HOME;

beforeAll(async () => {
  server = await serve<VoiceSocket>({ port: 0, routes: voiceRoutes, websocket: voiceSockets });
});

beforeEach(async () => {
  process.env.XDG_DATA_HOME = await testTempDir("voice");
});

afterAll(() => {
  server.stop();
  if (dataBefore === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = dataBefore;
});

/** Set voice up with a program that runs `script`. */
const install = async (script: string): Promise<void> => {
  const { program, model } = voicePlaces();
  await mkdir(dirname(program), { recursive: true });
  await writeFile(program, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  await writeFile(model, "the model");
};

/** Says something at once, and at the end how many bytes it heard and which model it got. */
const LISTENING = `echo '{"text":"so far","done":false}'
echo "{\\"text\\":\\"$(wc -c | tr -d ' ') bytes with $(cat "$1")\\",\\"done\\":true}"`;

/** Never done by itself; its process id is in the returned file. */
const installEndless = async (): Promise<() => Promise<number>> => {
  const file = `${voicePlaces().program}.pid`;
  await install(`echo $$ > "${file}.part"; mv "${file}.part" "${file}"; exec sleep 600`);
  return async () => {
    await waitFor("the program to start", () => Bun.file(file).exists());
    return Number(await readFile(file, "utf8"));
  };
};

const stopped = (pid: number): Promise<void> =>
  waitFor("the program to be stopped", async () => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });

type Recording = {
  readonly socket: WebSocket;
  readonly messages: VoiceMessageDto[];
  readonly closed: Promise<void>;
};

const record = async (): Promise<Recording> => {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/voice/socket`);
  const messages: VoiceMessageDto[] = [];
  socket.on("message", (data) => messages.push(JSON.parse((data as Buffer).toString()) as VoiceMessageDto));
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return { socket, messages, closed };
};

test("the words come while the sound goes, and the whole text when it stops", async () => {
  await install(LISTENING);
  const { socket, messages, closed } = await record();
  socket.send(new Uint8Array(1000));
  await waitFor("the first words", async () => messages.length > 0);
  expect(messages).toEqual([{ text: "so far", done: false }]);
  socket.send(new Uint8Array(500));
  socket.send(VOICE_STOP);
  await closed;
  expect(messages.slice(1)).toEqual([{ text: "1500 bytes with the model", done: true }]);
});

test("a recording ends by itself at its longest, with the text of all of it", async () => {
  await install(LISTENING);
  const { socket, messages, closed } = await record();
  // More than fits in the last message.
  const seconds = new Uint8Array(70 * VOICE_BYTES_PER_SECOND);
  for (let sent = 0; sent < VOICE_MAX_SECONDS + 70; sent += 70) socket.send(seconds);
  await closed;
  const most = VOICE_MAX_SECONDS * VOICE_BYTES_PER_SECOND;
  expect(messages.at(-1)).toEqual({ text: `${most} bytes with the model`, done: true });
});

test("a program that fails says why", async () => {
  await install("echo loading >&2; echo 'no such model' >&2; sleep 0.1; echo >&2; exit 1");
  const { messages, closed } = await record();
  await closed;
  expect(messages).toEqual([{ error: "Voice failed: no such model" }]);
});

test("a client that goes away stops the program", async () => {
  const started = await installEndless();
  const { socket } = await record();
  const pid = await started();
  socket.close();
  await stopped(pid);
});

test("a server that stops ends the recording that is going on", async () => {
  const started = await installEndless();
  await record();
  const pid = await started();
  closeVoice();
  await stopped(pid);
});

test("a second recording takes over from the first", async () => {
  const started = await installEndless();
  const first = await record();
  const pid = await started();
  await install(LISTENING);
  const second = await record();
  await first.closed;
  expect(first.messages).toEqual([{ error: "Another recording was started." }]);
  await stopped(pid);
  second.socket.send(VOICE_STOP);
  await second.closed;
  expect(second.messages.at(-1)).toEqual({ text: "0 bytes with the model", done: true });
});

test("a machine that is not set up says so before anyone speaks", async () => {
  const refusal = (): Promise<string> =>
    new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/voice/socket`);
      socket.once("open", () => reject(new Error("it opened")));
      socket.once("unexpected-response", (_request, response) => {
        let body = "";
        response.on("data", (data: Buffer) => (body += data.toString()));
        response.once("end", () => resolve(`${response.statusCode} ${body}`));
      });
    });
  expect(await refusal()).toMatch(/^409 .*bun run voice:setup/);
  await install(LISTENING);
  await rm(voicePlaces().model);
  expect(await refusal()).toMatch(/^409 /);
});
