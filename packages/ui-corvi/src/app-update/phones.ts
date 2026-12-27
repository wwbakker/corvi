import { useCallback, useEffect, useRef, useState } from "react";
import type { PhonesDto } from "@corvi/contracts/android-app";

import { apiClient } from "../app-root/api.ts";

export type PhonesView = {
  /** Null until the first look. */
  readonly found: PhonesDto | null;
  /** An install is under way. */
  readonly installing: boolean;
  /** Why an install did not start. */
  readonly refusal: string | null;
  readonly look: () => void;
  readonly install: (serial: string) => void;
};

/** The phones on the computer's cables. Looked for when the dialog opens and when the user asks, since
 * nothing tells when one is plugged in; followed while an install runs. */
export function usePhones(): PhonesView {
  const [found, setFound] = useState<PhonesDto | null>(null);
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  /** Which question is the last one: an answer to an earlier one is out of date. */
  const asked = useRef(0);
  const read = useCallback((): Promise<void> => {
    const question = ++asked.current;
    return apiClient.phones.list().then(
      (answer) => {
        if (question === asked.current) setFound(answer);
      },
      () => {}, // no answer changes nothing on screen
    );
  }, []);
  useEffect(() => void read(), [read]);

  const state = found?.install?.state;
  const installing = starting || state === "building" || state === "installing";
  useEffect(() => {
    if (!installing) return;
    const timer = setInterval(() => void read(), 1000);
    return () => clearInterval(timer);
  }, [installing, read]);

  const look = useCallback((): void => {
    setRefusal(null);
    void read();
  }, [read]);

  const install = useCallback(
    (serial: string): void => {
      setStarting(true);
      setRefusal(null);
      apiClient.phones
        .install({ serial })
        .then(
          (started) => {
            asked.current++;
            setFound((before) => before && { ...before, install: started });
          },
          (cause: unknown) => {
            setRefusal(cause instanceof Error ? cause.message : String(cause));
            void read();
          },
        )
        .finally(() => setStarting(false));
    },
    [read],
  );

  return { found, installing, refusal, look, install };
}
