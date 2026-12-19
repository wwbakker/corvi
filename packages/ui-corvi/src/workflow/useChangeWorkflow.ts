/** One change's workflow as the page holds it: read from the change's own source, re-read when the
 * server says changes moved (an agent's `workflow done` included), and written back through the
 * same client — moves as operations, edits as the whole file against the revision last read. */
import { useCallback, useEffect, useRef, useState } from "react";

import { ClientError } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import type {
  ChangeWorkflow,
  ChangeWorkflowResponseDto,
  WorkflowLibraryDto,
  WorkflowOperationDto,
} from "@corvi/contracts/change-workflow";
import { serializeChangeWorkflow } from "@corvi/change-workflow/model";
import { useServerEvent } from "../app-root/events.ts";
import { useChangeClient, useSource, useSourceAvailability } from "../app-root/sources/sources.ts";

export type ChangeWorkflowState = {
  /** The last answer; `undefined` while the first read is on its way. */
  readonly response: ChangeWorkflowResponseDto | undefined;
  readonly workflow: ChangeWorkflow | null;
  /** What the server refused last, in its words, until the next success. */
  readonly problem: string | null;
  readonly busy: boolean;
  readonly reload: () => void;
  /** A move or a single edit, as the user (`by: user`). */
  readonly operate: (operation: WorkflowOperationDto) => Promise<boolean>;
  /** Replace the graph: the canvas's drags and edits. A write against a file that moved since is
   * refused, the page re-reads, and the problem says so. */
  readonly replace: (next: ChangeWorkflow) => Promise<boolean>;
  readonly attach: (template: string) => Promise<boolean>;
  readonly detach: () => Promise<boolean>;
  /** Open the agent that waits for the change's setup now, or drop it. */
  readonly waitingAgent: (waiting: "start" | "drop") => Promise<boolean>;
};

const messageOf = (error: unknown): string =>
  error instanceof ClientError && error.status === 409
    ? "the workflow changed while you were editing it: reloaded"
    : error instanceof Error
      ? error.message
      : String(error);

export const useChangeWorkflow = (changeId: string, enabled = true): ChangeWorkflowState => {
  const client = useChangeClient();
  // A remote source that comes back is read again: the client stays the same object meanwhile.
  const available = useSourceAvailability(useSource()).status._tag === "available";
  const [response, setResponse] = useState<ChangeWorkflowResponseDto | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  // Only the newest read lands: a slow answer from before an edit must not undo it on screen.
  const sequence = useRef(0);
  // The revision the page last read or wrote.
  const revision = useRef<string | undefined>(undefined);
  // A run of graph edits made one on top of the other, before the first was answered. The first
  // is made against the revision the page showed when it was made; each later one against what
  // the one before it wrote — never against whatever was read meanwhile, which would quietly undo
  // an agent's move or the user's own halt toggle. A refused edit breaks the run: the rest were
  // made on top of it, and are dropped with it.
  const chain = useRef<{ pending: number; written: string | undefined; broken: boolean }>({
    pending: 0,
    written: undefined,
    broken: false,
  });
  // Writes go one at a time, in the order they were made.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const land = useCallback((next: ChangeWorkflowResponseDto) => {
    revision.current = next.revision;
    setResponse(next);
  }, []);

  const reload = useCallback(() => {
    if (!enabled || !available) return;
    const seq = ++sequence.current;
    client.workflow
      .read(ChangeId.make(changeId))
      .then((next) => {
        if (seq === sequence.current) land(next);
      })
      .catch(() => undefined);
  }, [changeId, client, enabled, available, land]);

  useEffect(reload, [reload]);
  useServerEvent("changes", reload);
  useServerEvent("source", reload);

  const run = useCallback(
    (work: () => Promise<ChangeWorkflowResponseDto>): Promise<boolean> => {
      setPending((count) => count + 1);
      const done = queue.current.then(async () => {
        try {
          const next = await work();
          sequence.current += 1;
          land(next);
          setProblem(null);
          return true;
        } catch (error) {
          setProblem(messageOf(error));
          reload();
          return false;
        } finally {
          setPending((count) => count - 1);
        }
      });
      queue.current = done;
      return done;
    },
    [reload, land],
  );

  const id = ChangeId.make(changeId);
  return {
    response,
    workflow: response?.workflow ?? null,
    problem,
    busy: pending > 0,
    reload,
    operate: (operation) => run(() => client.workflow.operate(id, operation, "user")),
    replace: (next) => {
      const text = serializeChangeWorkflow(next);
      const edits = chain.current;
      const first = edits.pending === 0;
      const base = revision.current;
      if (first) edits.broken = false;
      edits.pending += 1;
      return run(async () => {
        try {
          if (!first && edits.broken) throw new Error("an earlier edit was refused, so this one was dropped");
          const answer = await client.workflow.write(id, text, first ? base : edits.written);
          edits.written = answer.revision;
          return answer;
        } catch (error) {
          edits.broken = true;
          throw error;
        } finally {
          edits.pending -= 1;
        }
      });
    },
    attach: (template) => run(() => client.workflow.attach(id, template, "user")),
    detach: () => run(() => client.workflow.detach(id)),
    waitingAgent: (waiting) => run(() => client.workflow.waitingAgent(id, waiting)),
  };
};

/** The workflow templates and workflow steps one change can use, read once per change. */
/** The library, and a way to take the one a save answered with. */
export const useWorkflowLibrary = (
  changeId: string | undefined,
): readonly [WorkflowLibraryDto | undefined, (next: WorkflowLibraryDto) => void] => {
  const client = useChangeClient();
  const available = useSourceAvailability(useSource()).status._tag === "available";
  const [library, setLibrary] = useState<WorkflowLibraryDto | undefined>(undefined);
  useEffect(() => {
    if (changeId === undefined || !available) return;
    let alive = true;
    client.workflow
      .library(ChangeId.make(changeId))
      .then((next) => alive && setLibrary(next))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [changeId, client, available]);
  return [library, setLibrary] as const;
};
