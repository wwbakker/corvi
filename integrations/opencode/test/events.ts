/** opencode 2.4.5's events, in the shapes a running one sent, for the tests of what they mean. */
import type { HostEvent } from "../src/host.ts";

let count = 0;
const fresh = (prefix: string): string => `${prefix}_${++count}`;

export const created = (sessionID: string, parentID?: string): HostEvent => ({
  type: "session.created",
  data: { sessionID, ...(parentID === undefined ? {} : { parentID }) },
});
export const renamed = (sessionID: string, title: string): HostEvent => ({
  type: "session.renamed",
  data: { sessionID, title },
});
/** A message accepted and not yet delivered to a run. */
export const queued = (sessionID: string, inboxID: string, type = "user"): HostEvent => ({
  type: "session.inbox.enqueued",
  data: { sessionID, inboxID, item: { type } },
});
export const delivered = (sessionID: string, inboxID: string): HostEvent => ({
  type: "session.inbox.delivered",
  data: { sessionID, inboxID },
});
export const started = (sessionID: string): HostEvent => ({
  type: "session.execution.started",
  data: { sessionID },
});
export const said = (sessionID: string, text: string, message = fresh("msg"), ordinal = 0): HostEvent => ({
  type: "session.text.ended",
  data: { sessionID, assistantMessageID: message, ordinal, text },
});
export const ended = (sessionID: string): HostEvent => ({
  type: "session.execution.succeeded",
  data: { sessionID },
});
export const failed = (sessionID: string, message: string): HostEvent => ({
  type: "session.execution.failed",
  data: { sessionID, error: { message } },
});
export const permissionAsked = (sessionID: string, id: string): HostEvent => ({
  type: "permission.asked",
  data: { id, sessionID, action: "shell", resources: ["echo hi"] },
});
export const permissionReplied = (sessionID: string, requestID: string): HostEvent => ({
  type: "permission.replied",
  data: { sessionID, requestID },
});
export const questionAsked = (sessionID: string, id: string, question: string): HostEvent => ({
  type: "form.created",
  data: { form: { id, sessionID, title: "Questions", fields: [{ title: "Pick", description: question }] } },
});
export const shellStarted = (sessionID: string, id: string): HostEvent => ({
  type: "shell.created",
  data: { info: { id, metadata: { sessionID } } },
});
export const shellExited = (id: string): HostEvent => ({ type: "shell.exited", data: { id } });
