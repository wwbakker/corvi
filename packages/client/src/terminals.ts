/** The terminals of a change or a project: the window list, the terminal page's URL and window actions. */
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

import {
  mutableArray,
  request,
  terminalsPath,
  type RequestOptions,
  type Send,
  type TerminalsOf,
} from "./transport.ts";

export interface TerminalsApi {
  readonly list: (options?: RequestOptions) => Promise<TerminalsResponseDto>;
  readonly url: (of: TerminalsOf, options?: RequestOptions) => Promise<UrlDto>;
  readonly windowAction: (of: TerminalsOf, action: WindowActionBodyDto) => Promise<TerminalWindowDto[]>;
  /** One change's or project's windows, in the order of its tab row. */
  readonly windows: (of: TerminalsOf, options?: RequestOptions) => Promise<TerminalWindowDto[]>;
  /** What a pane shows, as text: the focused one of `window`, or exactly `pane` (default: the active
   * window), with `lines` rows of what is above the screen (default 0). An open page is not disturbed. */
  readonly screen: (
    of: TerminalsOf,
    query?: { readonly window?: string; readonly pane?: string; readonly lines?: number },
    options?: RequestOptions,
  ) => Promise<TerminalScreenDto>;
  /** Store a file dropped or pasted into the change's terminal on the server that runs its ptys,
   * under `name` (a clash is renamed, not overwritten). The answer is where it was stored. */
  readonly attach: (
    of: TerminalsOf,
    name: string,
    file: Blob,
    options?: RequestOptions,
  ) => Promise<TerminalAttachmentDto>;
  /** Report an agent status for one host session (the CLI reporter transport). */
  readonly setStatus: (body: TerminalStatusDto) => Promise<TerminalStatusResponseDto>;
  /** The terminal host this server is talking to, and whether it is the one it would have started. */
  readonly hostStatus: (options?: RequestOptions) => Promise<HostStatusDto>;
  /** Replace the host. Ends every session it held, so the caller asks the user first. */
  readonly restartHost: () => Promise<HostStatusDto>;
}

export const makeTerminalsApi = (send: Send): TerminalsApi => {
  return {
    list: async (options) => request(send, "GET", "/terminals", TerminalsResponseSchema, options),
    url: async (of, options) => request(send, "GET", terminalsPath(of, "terminal"), UrlSchema, options),
    windowAction: async (of, action) =>
      request(send, "POST", terminalsPath(of, "terminal/windows"), mutableArray(TerminalWindowSchema), {
        body: action,
      }),
    windows: async (of, options) =>
      request(
        send,
        "GET",
        terminalsPath(of, "terminal/windows"),
        mutableArray(TerminalWindowSchema),
        options,
      ),
    screen: async (of, query, options) => {
      const params = new URLSearchParams();
      if (query?.window !== undefined) params.set("window", query.window);
      if (query?.pane !== undefined) params.set("pane", query.pane);
      if (query?.lines !== undefined) params.set("lines", String(query.lines));
      return request(
        send,
        "GET",
        terminalsPath(of, "terminal/screen", params),
        TerminalScreenSchema,
        options,
      );
    },
    attach: async (of, name, file, options) =>
      request(
        send,
        "POST",
        terminalsPath(of, "terminal/attachments", new URLSearchParams({ name })),
        TerminalAttachmentSchema,
        { bytes: file, ...(options?.signal ? { signal: options.signal } : {}) },
      ),
    setStatus: async (body) =>
      request(send, "POST", "/terminals/status", TerminalStatusResponseSchema, { body }),
    hostStatus: async (options) => request(send, "GET", "/terminals/host", HostStatusSchema, options),
    restartHost: async () => request(send, "POST", "/terminals/host/restart", HostStatusSchema),
  };
};
