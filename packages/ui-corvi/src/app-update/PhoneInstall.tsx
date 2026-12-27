import { type JSX, useState } from "react";
import type { PhoneInstallDto } from "@corvi/contracts/android-app";

import { usePhones } from "./phones.ts";

const progressText = (install: PhoneInstallDto, name: string): string => {
  switch (install.state) {
    case "building":
      return "Building the app…";
    case "installing":
      return `Installing on ${name}. The phone may ask you to allow it.`;
    case "done":
      return `Installed on ${name}. Pair it with a code from Settings → Remote.`;
    case "failed":
      return `Not installed: ${install.reason ?? "it failed"}`;
  }
};

/**
 * The Android app's first install, on a phone connected by USB. Later versions reach a paired phone
 * by themselves. Shown only on a computer that can build the app.
 */
export function PhoneInstall(): JSX.Element | null {
  const { found, installing, refusal, look, install } = usePhones();
  const [chosen, setChosen] = useState("");
  if (!found?.available) return null;

  const ready = found.phones.filter((phone) => phone.allowed);
  const locked = found.phones.filter((phone) => !phone.allowed);
  const phone = ready.find(({ serial }) => serial === chosen) ?? ready[0];
  const last = found.install;
  const nameOf = (serial: string): string =>
    found.phones.find((known) => known.serial === serial)?.name ?? "the phone";

  return (
    <div className="update-worktree">
      <label htmlFor="update-phone">Android app</label>
      <div className="update-worktree-row">
        <select
          id="update-phone"
          value={phone?.serial ?? ""}
          onChange={(e) => setChosen(e.target.value)}
          disabled={phone === undefined || installing}
        >
          {phone === undefined && <option value="">No phone connected</option>}
          {ready.map(({ serial, name }) => (
            <option key={serial} value={serial}>
              {ready.some((other) => other.name === name && other.serial !== serial)
                ? `${name} (${serial})`
                : name}
            </option>
          ))}
        </select>
        {phone !== undefined && (
          <button type="button" onClick={() => install(phone.serial)} disabled={installing}>
            {installing ? "Installing…" : "Install on connected phone"}
          </button>
        )}
        <button type="button" onClick={look} disabled={installing}>
          Look again
        </button>
      </div>
      {locked.map(({ serial, name }) => (
        <p key={serial} className="hint">
          {name} does not trust this computer yet: allow USB debugging on its screen, then look again.
        </p>
      ))}
      {found.phones.length === 0 && last === null && (
        <p className="hint">
          For the first install, connect a phone by USB and turn on USB debugging in its developer options.
          After that, the app offers its own updates.
        </p>
      )}
      {last !== null && (
        <p className={last.state === "failed" ? "hint error" : "hint"}>
          {progressText(last, nameOf(last.serial))}
        </p>
      )}
      {refusal !== null && <p className="hint error">{refusal}</p>}
    </div>
  );
}
