/** How many questions of a workspace still wait for an answer: the sidebar's count. Read from
 * the workspace's own server and again whenever its questions change. An unreachable server, or a
 * read that fails, leaves the last count standing: a count that flickers to nothing says the
 * questions were answered. */
import { useCallback, useEffect, useRef, useState } from "react";

import type { CorviClient } from "@corvi/client";
import { useQuestionsEvent } from "./useQuestionsEvent.ts";

export function useOpenQuestions(input: {
  readonly client: CorviClient;
  /** The page's source: `""` for the local server, a remote workspace's id otherwise. */
  readonly source: string;
  readonly workspace: string | undefined;
  /** The source's generation: a retargeted source's count was never the new target's. */
  readonly generation: string | number;
  readonly available: boolean;
}): number {
  const { client, source, workspace, generation, available } = input;
  const [open, setOpen] = useState(0);
  // The newest read wins: one for another workspace, or an older one answering late, is dropped.
  const loadSeq = useRef(0);
  const load = useCallback((): void => {
    if (!available) return;
    const seq = ++loadSeq.current;
    client.questions
      .overview(workspace)
      .then((overview) => {
        if (seq === loadSeq.current) setOpen(overview.open);
      })
      .catch(() => {});
  }, [client, workspace, available, generation]);
  useEffect(() => {
    loadSeq.current += 1;
    setOpen(0);
  }, [source, workspace, generation]);
  useEffect(load, [load]);
  useQuestionsEvent(source, load);
  return open;
}
