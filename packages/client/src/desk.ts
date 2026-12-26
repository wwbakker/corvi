/** Telling the server that this page is used, or is no longer. */
import { TerminalStatusResponseSchema } from "@corvi/contracts/api";
import type { DeskReportDto } from "@corvi/contracts/desk";

import { type Send, request } from "./transport.ts";

export interface DeskApi {
  readonly report: (report: DeskReportDto) => Promise<void>;
}

export const makeDeskApi = (send: Send): DeskApi => ({
  report: async (report) => {
    await request(send, "POST", "/desk", TerminalStatusResponseSchema, { body: report });
  },
});
