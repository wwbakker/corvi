/** A change's questions and its agent's inbox, and the Questions page's overview. */
import type { ChangeId } from "@corvi/contracts/changes";
import {
  ChangeQuestionsSchema,
  InboxNextSchema,
  InboxReadSchema,
  InboxUnreadSchema,
  QuestionSchema,
  QuestionsAskedSchema,
  QuestionsOverviewSchema,
  type ChangeQuestionsDto,
  type InboxNextDto,
  type InboxReadDto,
  type InboxUnreadDto,
  type QuestionAnswerInputDto,
  type QuestionDto,
  type QuestionSessionDto,
  type QuestionsAskRequestDto,
  type QuestionsAskedDto,
  type QuestionsOverviewDto,
} from "@corvi/contracts/questions";

import { changePath, request, type RequestOptions, type Send } from "./transport.ts";

export interface QuestionsApi {
  /** A workspace's active changes with their questions (the Questions page). */
  readonly overview: (workspace?: string, options?: RequestOptions) => Promise<QuestionsOverviewDto>;
  readonly list: (changeId: ChangeId, options?: RequestOptions) => Promise<ChangeQuestionsDto>;
  /** Ask as the change's agent. Not idempotent: a retry asks again. */
  readonly ask: (
    changeId: ChangeId,
    body: QuestionsAskRequestDto,
    options?: RequestOptions,
  ) => Promise<QuestionsAskedDto>;
  /** Send the user's answers for one change, together. */
  readonly answer: (
    changeId: ChangeId,
    answers: readonly QuestionAnswerInputDto[],
    options?: RequestOptions,
  ) => Promise<ChangeQuestionsDto>;
  readonly withdraw: (changeId: ChangeId, question: number, options?: RequestOptions) => Promise<QuestionDto>;
  /** How many answers the change's agent has not read. */
  readonly unread: (changeId: ChangeId, options?: RequestOptions) => Promise<InboxUnreadDto>;
  /** The unread inbox items, which this call marks read. */
  readonly readInbox: (changeId: ChangeId, options?: RequestOptions) => Promise<InboxReadDto>;
  /** A harness extension's long poll: the notice to submit into this pane's session once it sits
   * idle with unread answers, or `none` after the park. */
  readonly next: (
    changeId: ChangeId,
    session: QuestionSessionDto,
    options?: RequestOptions,
  ) => Promise<InboxNextDto>;
}

export const makeQuestionsApi = (send: Send): QuestionsApi => ({
  overview: (workspace, options) =>
    request(
      send,
      "GET",
      `/questions${workspace ? `?workspace=${encodeURIComponent(workspace)}` : ""}`,
      QuestionsOverviewSchema,
      options,
    ),
  list: (changeId, options) =>
    request(send, "GET", `${changePath(changeId)}/questions`, ChangeQuestionsSchema, options),
  ask: (changeId, body, options) =>
    request(send, "POST", `${changePath(changeId)}/questions`, QuestionsAskedSchema, { ...options, body }),
  answer: (changeId, answers, options) =>
    request(send, "POST", `${changePath(changeId)}/questions/answers`, ChangeQuestionsSchema, {
      ...options,
      body: { answers },
    }),
  withdraw: (changeId, question, options) =>
    request(send, "POST", `${changePath(changeId)}/questions/${question}/withdraw`, QuestionSchema, options),
  unread: (changeId, options) =>
    request(send, "GET", `${changePath(changeId)}/inbox`, InboxUnreadSchema, options),
  readInbox: (changeId, options) =>
    request(send, "POST", `${changePath(changeId)}/inbox/read`, InboxReadSchema, options),
  next: (changeId, session, options) =>
    request(
      send,
      "GET",
      `${changePath(changeId)}/inbox/next?session=${encodeURIComponent(session.sessionId)}&incarnation=${session.incarnation}`,
      InboxNextSchema,
      options,
    ),
});
