/**
 * The Orchestrator tab's settings row: how many changes may work at once, how many may be open,
 * how long a change keeps its slot after its agent stops, and the harness profile the next Start
 * runs. Each edits the workspace's own value (the settings page shows the same keys); an empty
 * field takes the workspace's value away, so the global one applies again.
 */
import { type JSX, useEffect, useState } from "react";
import type { CorviClient } from "@corvi/client";
import type { HarnessProfileSummaryDto } from "@corvi/contracts/harness-profiles";
import type { OrchestratorSettingsDto, OrchestratorSettingsPatchDto } from "@corvi/contracts/orchestrator";
import { offMark, offeredHarnessProfiles } from "../harnesses/offered.ts";

type NumberKey = "maxActive" | "maxOpen" | "cooldownSeconds";

/** One number setting: a draft while typed, sent when the field is left or Enter is pressed. */
function NumberSetting({
  label,
  hint,
  own,
  placeholder,
  min,
  disabled,
  failures,
  onCommit,
}: {
  label: string;
  hint: string;
  own: number | undefined;
  placeholder: string;
  min: number;
  disabled: boolean;
  /** How many writes have failed: one more puts the draft back to what is stored. */
  failures: number;
  onCommit: (value: number | null) => void;
}): JSX.Element {
  const [draft, setDraft] = useState(own === undefined ? "" : String(own));
  useEffect(() => setDraft(own === undefined ? "" : String(own)), [own, failures]);
  const commit = (): void => {
    const text = draft.trim();
    if (text === "") {
      if (own !== undefined) onCommit(null);
      return;
    }
    const value = Number(text);
    if (!Number.isInteger(value) || value < min) {
      // Not a value the setting takes: back to what is stored rather than a refused write.
      setDraft(own === undefined ? "" : String(own));
      return;
    }
    if (value !== own) onCommit(value);
  };
  return (
    <label className="feedback-orchestrator-setting" title={hint}>
      <span>{label}</span>
      <input
        type="number"
        min={min}
        step={1}
        inputMode="numeric"
        value={draft}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
}

type ProfileChoice = { readonly key: string; readonly label: string; readonly problem?: string };

export function OrchestratorSettings({
  client,
  workspace,
  running,
  onChanged,
}: {
  client: CorviClient;
  workspace?: string;
  /** Whether the orchestrator runs: its harness profile is then fixed until it is stopped. */
  running: boolean;
  /** After a write: the status the tab shows depends on these values. */
  onChanged: () => void;
}): JSX.Element | null {
  const [settings, setSettings] = useState<OrchestratorSettingsDto | null>(null);
  const [listed, setListed] = useState<readonly HarnessProfileSummaryDto[]>([]);
  // Bumped by a write that failed: the number fields put their drafts back to what is stored.
  const [failures, setFailures] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    client.orchestrator
      .settings(workspace)
      .then((read) => live && setSettings(read))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [client, workspace]);

  // Read once per workspace; which of them the picker offers depends on the stored choice, and is
  // worked out on each render rather than read again.
  useEffect(() => {
    let live = true;
    client.harnessProfiles
      .choices(workspace === undefined ? {} : { workspace })
      .then((listed) => live && setListed(listed.harnessProfiles))
      .catch(() => live && setListed([]));
    return () => {
      live = false;
    };
  }, [client, workspace]);

  if (settings === null) return error === null ? null : <div className="error-banner">{error}</div>;

  const write = async (patch: OrchestratorSettingsPatchDto): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      setSettings(await client.orchestrator.writeSettings(patch, workspace));
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      setFailures((count) => count + 1);
    } finally {
      setSaving(false);
    }
  };
  const numberSetting = (key: NumberKey) => (value: number | null) => void write({ [key]: value });

  const { own, effective } = settings;
  const profiles: readonly ProfileChoice[] = offeredHarnessProfiles(listed, own.harnessProfile)
    .map((profile) => ({
      key: profile.key,
      label: `${profile.label} (${profile.source})${offMark(profile)}`,
      ...(profile.problem === undefined ? {} : { problem: profile.problem }),
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
  // While nothing is chosen here, what is in effect is the inherited default, and the option says
  // which profile that is.
  const defaultLabel = own.harnessProfile === undefined ? `Default (${effective.harnessProfile})` : "Default";
  const selectedKnown =
    own.harnessProfile === undefined || profiles.some((p) => p.key === own.harnessProfile);

  return (
    <div className="feedback-orchestrator-settings" aria-label="Orchestrator settings">
      <NumberSetting
        label="Working at once"
        hint="How many of the changes the orchestrator started may have an agent working at the same time. Empty: the global setting."
        own={own.maxActive}
        placeholder={String(effective.maxActive)}
        min={1}
        disabled={saving}
        failures={failures}
        onCommit={numberSetting("maxActive")}
      />
      <NumberSetting
        label="Open at most"
        hint="How many of the changes the orchestrator started may be open at once, working or waiting for you. Empty: the global setting, or no limit."
        own={own.maxOpen}
        placeholder={effective.maxOpen === undefined ? "no limit" : String(effective.maxOpen)}
        min={1}
        disabled={saving}
        failures={failures}
        onCommit={numberSetting("maxOpen")}
      />
      <NumberSetting
        label="Cooldown (s)"
        hint="How long a change keeps its slot after its agent stops working, so a quick answer does not let another change start in between. 0 frees the slot at once."
        own={own.cooldownSeconds}
        placeholder={String(effective.cooldownSeconds)}
        min={0}
        disabled={saving}
        failures={failures}
        onCommit={numberSetting("cooldownSeconds")}
      />
      <label
        className="feedback-orchestrator-setting"
        title={
          running
            ? "The harness profile the orchestrator runs. Stop it to choose another: the choice applies at a Start."
            : "The harness profile the orchestrator runs."
        }
      >
        <span>Harness profile</span>
        <select
          value={own.harnessProfile ?? ""}
          // It applies at a Start: while one runs, Stop first, so the pane and the choice agree.
          disabled={saving || running}
          onChange={(event) =>
            void write({ harnessProfile: event.target.value === "" ? null : event.target.value })
          }
        >
          <option value="">{defaultLabel}</option>
          {!selectedKnown && own.harnessProfile !== undefined && (
            <option value={own.harnessProfile}>{own.harnessProfile}</option>
          )}
          {profiles.map((profile) => (
            // A profile with a problem would fail at Start: shown, and not offered.
            <option key={profile.key} value={profile.key} disabled={profile.problem !== undefined}>
              {profile.label}
              {profile.problem === undefined ? "" : ` — ${profile.problem}`}
            </option>
          ))}
        </select>
      </label>
      {error && <div className="error-banner">{error}</div>}
    </div>
  );
}
