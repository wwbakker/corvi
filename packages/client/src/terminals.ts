/** The change's terminals: the window list, the terminal page's URL and window actions. */
import {
  BuiltImages,
  ContainerProfileChoices,
  RemovedImages,
  RunnerChoices,
  GiveUpWorkerResponse,
  WorkersResponse,
  type BuiltImagesDto,
  type ContainerProfileChoiceDto,
  type RemovedImagesDto,
  type RunnerChoicesDto,
  type WorkerInfoDto,
} from "@corvi/contracts/runners";
import {
  TerminalsResponseSchema,
  TerminalWindowSchema,
  TerminalStatusResponseSchema,
  HostStatusSchema,
  TerminalAttachmentSchema,
  TerminalScreenSchema,
  UrlSchema,
  type HostStatusDto,
  type TerminalAttachmentDto,
  type TerminalScreenDto,
  type TerminalWindowDto,
  type TerminalStatusDto,
  type TerminalStatusResponseDto,
  type TerminalsResponseDto,
  type UrlDto,
  type WindowActionBodyDto,
} from "@corvi/contracts/api";
import type { ChangeId } from "@corvi/contracts/changes";

import { changePath, mutableArray, type RequestOptions, type Send, request } from "./transport.ts";

export interface TerminalsApi {
  readonly list: (options?: RequestOptions) => Promise<TerminalsResponseDto>;
  readonly url: (changeId: ChangeId, options?: RequestOptions) => Promise<UrlDto>;
  readonly windowAction: (changeId: ChangeId, action: WindowActionBodyDto) => Promise<TerminalWindowDto[]>;
  /** One change's windows, in the order of its tab row. */
  readonly windows: (changeId: ChangeId, options?: RequestOptions) => Promise<TerminalWindowDto[]>;
  /** What a pane shows, as text: the focused one of `window`, or exactly `pane` (default: the active
   * window), with `lines` rows of what is above the screen (default 0). An open page is not disturbed. */
  readonly screen: (
    changeId: ChangeId,
    query?: { readonly window?: string; readonly pane?: string; readonly lines?: number },
    options?: RequestOptions,
  ) => Promise<TerminalScreenDto>;
  /** Store a file dropped or pasted into the change's terminal on the server that runs its ptys,
   * under `name` (a clash is renamed, not overwritten). The answer is where it was stored. */
  readonly attach: (
    changeId: ChangeId,
    name: string,
    file: Blob,
    options?: RequestOptions,
  ) => Promise<TerminalAttachmentDto>;
  /** Report an agent status for one host session (the CLI reporter transport). */
  readonly setStatus: (body: TerminalStatusDto) => Promise<TerminalStatusResponseDto>;
  /** The terminal host this server is talking to, and whether it is the one it would have started. */
  readonly hostStatus: (options?: RequestOptions) => Promise<HostStatusDto>;
  /** The workers the server can run a session on, the local one first. */
  readonly workers: (options?: RequestOptions) => Promise<readonly WorkerInfoDto[]>;
  /** Give up a worker that will not return; answers the changes that go on from the server's copy. */
  readonly giveUpWorker: (id: string, options?: RequestOptions) => Promise<readonly string[]>;
  /** Where a new window of the change would run, and what it can be asked to run on instead. */
  readonly runnerChoices: (changeId: ChangeId, options?: RequestOptions) => Promise<RunnerChoicesDto>;
  /** The container profiles a scope's settings can name: a workspace's files, or with none named
   * every workspace's. */
  readonly containerProfiles: (
    workspace?: string,
    options?: RequestOptions,
  ) => Promise<readonly ContainerProfileChoiceDto[]>;
  /** The images this machine's worker built for profiles' Containerfiles. */
  readonly builtImages: (options?: RequestOptions) => Promise<BuiltImagesDto>;
  /** Start the local worker and list its built images: for a person's click, never a page's load. */
  readonly startAndListImages: () => Promise<BuiltImagesDto>;
  /** Remove one built image that no container was made from: a profile that builds it builds it
   * again, from the start. */
  readonly removeImage: (tag: string) => Promise<RemovedImagesDto>;
  /** Remove every built image no profile file builds and no container uses. */
  readonly removeUnusedImages: () => Promise<RemovedImagesDto>;
  /** Replace the host. Ends every session it held, so the caller asks the user first. */
  readonly restartHost: () => Promise<HostStatusDto>;
}

export const makeTerminalsApi = (send: Send): TerminalsApi => {
  const change = changePath;

  return {
    list: async (options) => request(send, "GET", "/terminals", TerminalsResponseSchema, options),
    url: async (changeId, options) =>
      request(send, "GET", `${change(changeId)}/terminal`, UrlSchema, options),
    windowAction: async (changeId, action) =>
      request(send, "POST", `${change(changeId)}/terminal/windows`, mutableArray(TerminalWindowSchema), {
        body: action,
      }),
    windows: async (changeId, options) =>
      request(
        send,
        "GET",
        `${change(changeId)}/terminal/windows`,
        mutableArray(TerminalWindowSchema),
        options,
      ),
    screen: async (changeId, query, options) => {
      const params = new URLSearchParams();
      if (query?.window !== undefined) params.set("window", query.window);
      if (query?.pane !== undefined) params.set("pane", query.pane);
      if (query?.lines !== undefined) params.set("lines", String(query.lines));
      const suffix = params.size > 0 ? `?${params.toString()}` : "";
      return request(
        send,
        "GET",
        `${change(changeId)}/terminal/screen${suffix}`,
        TerminalScreenSchema,
        options,
      );
    },
    attach: async (changeId, name, file, options) =>
      request(
        send,
        "POST",
        `${change(changeId)}/terminal/attachments?name=${encodeURIComponent(name)}`,
        TerminalAttachmentSchema,
        { bytes: file, ...(options?.signal ? { signal: options.signal } : {}) },
      ),
    setStatus: async (body) =>
      request(send, "POST", "/terminals/status", TerminalStatusResponseSchema, { body }),
    hostStatus: async (options) => request(send, "GET", "/terminals/host", HostStatusSchema, options),
    workers: async (options) => (await request(send, "GET", "/workers", WorkersResponse, options)).workers,
    giveUpWorker: async (id, options) =>
      (
        await request(
          send,
          "POST",
          `/workers/${encodeURIComponent(id)}/give-up`,
          GiveUpWorkerResponse,
          options,
        )
      ).changes,
    runnerChoices: async (changeId, options) =>
      request(send, "GET", `${changePath(changeId)}/runner`, RunnerChoices, options),
    containerProfiles: async (workspace, options) =>
      (
        await request(
          send,
          "GET",
          `/container-profiles${workspace === undefined ? "" : `?workspace=${encodeURIComponent(workspace)}`}`,
          ContainerProfileChoices,
          options,
        )
      ).containers,
    builtImages: async (options) => request(send, "GET", "/workers/images", BuiltImages, options),
    startAndListImages: async () => request(send, "POST", "/workers/images", BuiltImages),
    removeImage: async (tag) =>
      request(send, "POST", "/workers/images/remove", RemovedImages, { body: { tag } }),
    removeUnusedImages: async () => request(send, "POST", "/workers/images/remove-unused", RemovedImages),
    restartHost: async () => request(send, "POST", "/terminals/host/restart", HostStatusSchema),
  };
};
