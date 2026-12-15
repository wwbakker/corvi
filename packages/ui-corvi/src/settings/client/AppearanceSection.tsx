import { type JSX, type ReactNode, useEffect, useState } from "react";
import type { TextSizeChange } from "@corvi/terminals/model";
import { DEFAULT_THEME, THEMES, type ThemeId } from "../../domain/theme.ts";
import { chooseTheme, themeInUse } from "../../app-root/theme.ts";
import { chooseMonoFont, monoFontInUse, loadSymbolsFont } from "../../app-root/monoFont.ts";
import {
  canResizeInterface,
  interfaceSize,
  terminalFontSize,
  useSteppedSize,
  type SteppedSize,
} from "../../app-root/textSize.ts";
import { InfoIcon } from "../../app-root/ui/icons.tsx";

/**
 * The theme picker, the monospace font and the text sizes.
 *
 * All are per device, not part of the config file: each choice is a browser cookie and
 * applies the moment it is made, so this section sits outside the page's draft and has no save
 * of its own. The swatches are painted from each theme's tokens (`styles.css`), not from colours
 * repeated here.
 */
export function AppearanceSection(): JSX.Element {
  const [theme, setTheme] = useState<ThemeId>(themeInUse);

  const pick = (choice: ThemeId): void => {
    chooseTheme(choice);
    setTheme(choice);
  };

  return (
    <div className="form">
      <p className="hint">
        The theme, the font and the text sizes belong to this device: the browser keeps them, and a choice
        applies at once. There is nothing to save here.
      </p>
      <div className="theme-choices" role="radiogroup" aria-label="Theme">
        {THEMES.map((choice) => (
          <label key={choice.id} className={choice.id === theme ? "theme-choice current" : "theme-choice"}>
            <input
              type="radio"
              name="theme"
              value={choice.id}
              checked={choice.id === theme}
              onChange={() => pick(choice.id)}
            />
            <span className="preview" data-theme={choice.id} aria-hidden="true" />
            <span className="name">
              {choice.name}
              {choice.id === DEFAULT_THEME && <span className="badge">default</span>}
            </span>
            <span className="blurb">{choice.blurb}</span>
          </label>
        ))}
      </div>
      <MonoFontField />
      <TerminalSizeField />
      {canResizeInterface() && <InterfaceSizeField />}
    </div>
  );
}

/** A size with a button either way and a way back. `children` go under it. */
function SizeField({
  name,
  size,
  unit,
  children,
}: {
  readonly name: string;
  readonly size: SteppedSize;
  readonly unit: string;
  readonly children: ReactNode;
}): JSX.Element {
  const value = useSteppedSize(size);
  const button = (change: TextSizeChange, verb: string, label: string): JSX.Element => (
    <button
      type="button"
      aria-label={`${verb} ${name.toLowerCase()}`}
      disabled={!size.can(change)}
      onClick={() => size.change(change)}
    >
      {label}
    </button>
  );
  return (
    <div className="field">
      <span className="label">{name}</span>
      <div className="size-stepper" role="group" aria-label={name}>
        {button("smaller", "Smaller", "−")}
        <output>
          {value}
          {unit}
        </output>
        {button("larger", "Larger", "+")}
        {button("reset", "Reset", "Reset")}
      </div>
      {children}
    </div>
  );
}

function TerminalSizeField(): JSX.Element {
  const fontSize = useSteppedSize(terminalFontSize);
  return (
    <SizeField name="Terminal text size" size={terminalFontSize} unit=" px">
      <code className="terminal-size-sample" style={{ fontSize }} aria-hidden="true">
        $ git status
      </code>
      <small>
        In a terminal, Ctrl or ⌘ with <code>+</code>, <code>-</code> and <code>0</code> changes it too, and so
        does the right-click menu.
      </small>
    </SizeField>
  );
}

function InterfaceSizeField(): JSX.Element {
  return (
    <SizeField name="Interface size" size={interfaceSize} unit="%">
      <small>
        Scales the whole window, terminals included. Outside a terminal, Ctrl or ⌘ with <code>+</code>,{" "}
        <code>-</code> and <code>0</code> changes it too.
      </small>
    </SizeField>
  );
}

/**
 * The family that goes in front of the page's monospace stack, typed by name. It applies as it is
 * typed, so the field itself — which is set in that stack — previews it. A div rather than a
 * `<label>`: the info button inside one would be named by the label, and a click on it would focus
 * the input.
 */
function MonoFontField(): JSX.Element {
  const [typed, setTyped] = useState<string>(monoFontInUse);
  /** Null until the check answers: no warning flashes up while the font is still loading. */
  const [symbolsLoaded, setSymbolsLoaded] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    void loadSymbolsFont().then((loaded) => {
      if (current) setSymbolsLoaded(loaded);
    });
    return () => {
      current = false;
    };
  }, []);

  const change = (value: string): void => {
    setTyped(value);
    chooseMonoFont(value);
  };

  return (
    <div className="field mono-font">
      <span className="label">
        <label htmlFor="mono-font">Monospace font</label>
        {/* A button only so the tip can be reached by keyboard: it shows on hover and on focus. */}
        <button
          type="button"
          className="info-tip"
          aria-label="Finding a font's name"
          aria-describedby="mono-font-where"
        >
          <InfoIcon />
          <span className="tip" role="tooltip" id="mono-font-where">
            Type the font&apos;s family name as your system lists it. On macOS, open <b>Font Book</b> and use
            the name shown for the family, e.g. <code>JetBrainsMono Nerd Font Mono</code>. On Linux, run{" "}
            <code>fc-list : family</code> in a terminal.
          </span>
        </button>
      </span>
      <input
        id="mono-font"
        value={typed}
        placeholder="Empty: the system's monospace font"
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => change(e.target.value)}
      />
      <small>
        Used by terminals, the editor and code. A font that is not installed falls back to the default. Icons
        that programs print, such as an agent&apos;s footer, come from the bundled Nerd Fonts symbols either
        way.
      </small>
      {symbolsLoaded === false && (
        <small className="warn">
          The bundled icon font did not load, so those icons show as boxes. Run <code>bun run fonts</code>,
          then rebuild.
        </small>
      )}
    </div>
  );
}
