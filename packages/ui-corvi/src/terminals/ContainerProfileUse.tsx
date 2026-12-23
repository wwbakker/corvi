/** What a container profile needs beside its file: a value for each variable it names, and building its
 * image again. A value is a secret of this server: the page says which are set, and never shows one. */
import { type JSX, useEffect, useState } from "react";

import type { CorviClient } from "@corvi/client";
import type { ContainerVariablesDto } from "@corvi/contracts/config";
import type { BuiltImageDto, BuiltImagesDto } from "@corvi/contracts/runners";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function Variable({
  name,
  set,
  onSet,
}: {
  readonly name: string;
  /** Where its value comes from now. */
  readonly set: "own" | "shared" | undefined;
  readonly onSet: (value: string | undefined) => Promise<void>;
}): JSX.Element {
  const [typed, setTyped] = useState("");
  return (
    <form
      className="row"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed !== "") void onSet(typed).then(() => setTyped(""));
      }}
    >
      <code>{name}</code>
      <input
        type="password"
        aria-label={`value of ${name}`}
        autoComplete="off"
        placeholder={set === "own" ? "set" : set === "shared" ? "set for every workspace" : "no value"}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
      <button type="submit" className="choose" disabled={typed === ""}>
        Set
      </button>
      {set === "own" && (
        <button
          type="button"
          className="remove"
          aria-label={`Forget the value of ${name}`}
          onClick={() => void onSet(undefined)}
        >
          ×
        </button>
      )}
    </form>
  );
}

export function ContainerVariables({
  client,
  workspace,
  names,
}: {
  readonly client: CorviClient;
  /** The workspace whose containers get them. */
  readonly workspace: string;
  /** The variables the profile names. */
  readonly names: readonly string[];
}): JSX.Element | null {
  const [set, setSet] = useState<ContainerVariablesDto>();
  const [problem, setProblem] = useState<string>();
  const wanted = names.length > 0;
  useEffect(() => {
    if (!wanted) return;
    let shown = true;
    client.settings.containerVariables(workspace).then(
      (found) => shown && setSet(found),
      (error: unknown) => shown && setProblem(messageOf(error)),
    );
    return () => {
      shown = false;
    };
  }, [client, workspace, wanted]);
  if (!wanted) return null;
  return (
    <div className="container-variables" role="group" aria-label="Values of its variables">
      {names.map((name) => (
        <Variable
          key={name}
          name={name}
          set={set?.own.includes(name) ? "own" : set?.shared.includes(name) ? "shared" : undefined}
          onSet={async (value) => {
            setProblem(undefined);
            try {
              setSet(
                await client.settings.setContainerVariable({
                  workspace,
                  name,
                  ...(value === undefined ? {} : { value }),
                }),
              );
            } catch (error) {
              setProblem(messageOf(error));
            }
          }}
        />
      ))}
      {problem !== undefined && <p className="error">{problem}</p>}
    </div>
  );
}

/** The image the profile was built into, and building it again: removing it does, as the next container
 * finds none. Nothing is shown for a profile that has none. While nothing runs here yet the images are
 * not known, and asking to rebuild looks for one first. */
export function ProfileImage({
  client,
  profileKey,
}: {
  readonly client: CorviClient;
  readonly profileKey: string;
}): JSX.Element | null {
  const [listed, setListed] = useState<BuiltImagesDto>();
  const [said, setSaid] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let shown = true;
    setSaid(undefined);
    client.terminals.builtImages().then(
      (found) => shown && setListed(found),
      () => undefined,
    );
    return () => {
      shown = false;
    };
  }, [client, profileKey]);
  const imageIn = (images: BuiltImagesDto | undefined): BuiltImageDto | undefined =>
    images?.images.find((one) => one.profiles.some((profile) => profile.key === profileKey));
  const image = imageIn(listed);
  const known = image !== undefined || listed?.stopped === true;
  if (!known && said === undefined) return null;
  const rebuild = async (): Promise<void> => {
    setBusy(true);
    try {
      const found = image === undefined ? await client.terminals.startAndListImages() : undefined;
      if (found?.problem !== undefined) return setSaid(found.problem);
      const now = image ?? imageIn(found);
      const failed = now === undefined ? [] : (await client.terminals.removeImage(now.tag)).failed;
      setSaid(
        failed.length > 0
          ? failed.map((one) => one.reason).join(" ")
          : "The next container builds it from the start.",
      );
      if (failed.length === 0) setListed(undefined);
    } catch (error) {
      setSaid(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <p className="hint profile-image">
      {image !== undefined && (
        <span>
          Built {image.created}, {image.size}
        </span>
      )}
      {known && (
        <button type="button" className="choose" disabled={busy} onClick={() => void rebuild()}>
          Rebuild its image
        </button>
      )}
      {said !== undefined && <span role="status">{said}</span>}
    </p>
  );
}
