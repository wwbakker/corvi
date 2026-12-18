/** A profile kind's field specs with `harness:` offered from the server's catalog: the editors'
 * completion, lint and form choose among the harnesses this Corvi has, never a list in the page.
 * Until the catalog answers (or when it cannot), the field stays free text. */
import { useEffect, useMemo, useState } from "react";
import type { FieldSpec } from "@corvi/markdown/fields";
import { apiClient } from "../app-root/api.ts";

/** The specs with `harness:` a choice of `ids`; unchanged when there are none. Pure, for a test. */
export const withHarnessChoices = (
  specs: readonly FieldSpec[],
  ids: readonly string[],
): readonly FieldSpec[] =>
  ids.length === 0
    ? specs
    : specs.map((spec) =>
        spec.name === "harness" ? { ...spec, input: { kind: "choice", choices: ids } } : spec,
      );

/** `specs` with the catalog's harness ids, once the catalog has answered. */
export const useHarnessCatalogFields = (specs: readonly FieldSpec[]): readonly FieldSpec[] => {
  const [ids, setIds] = useState<readonly string[]>([]);
  useEffect(() => {
    let current = true;
    apiClient.harnessProfiles
      .harnesses()
      .then((catalog) => {
        if (current) setIds(catalog.harnesses.map((harness) => harness.id));
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return useMemo(() => withHarnessChoices(specs, ids), [specs, ids]);
};
