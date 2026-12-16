import { useLayoutEffect, useState } from "react";

import { modes, themes, vscodeAppearance } from "../theme/appearance";
import type { Appearance, ColorScheme } from "../theme/appearance";

export const useAppearance = (
  value: Appearance,
  platform: "macos" | "vscode"
) => {
  const [system, setSystem] = useState<{
    contrast: boolean;
    scheme: ColorScheme;
  }>(() =>
    platform === "vscode"
      ? vscodeAppearance(document.body.classList)
      : {
          contrast: false,
          scheme: window.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark"
            : "light",
        }
  );

  useLayoutEffect(() => {
    if (platform === "vscode") {
      const update = () => {
        setSystem(vscodeAppearance(document.body.classList));
      };
      const observer = new MutationObserver(update);
      observer.observe(document.body, { attributeFilter: ["class"] });
      update();
      return () => {
        observer.disconnect();
      };
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => {
      setSystem({ contrast: false, scheme: media.matches ? "dark" : "light" });
    };
    media.addEventListener("change", update);
    update();
    return () => {
      media.removeEventListener("change", update);
    };
  }, [platform]);

  const scheme =
    system.contrast || value.mode === "system" ? system.scheme : value.mode;
  const palette = system.contrast ? "vscode-contrast" : value[scheme];
  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    dataset.colorScheme = scheme;
    dataset.palette = palette;
    return () => {
      delete dataset.colorScheme;
      delete dataset.palette;
    };
  }, [palette, scheme]);
  return { contrast: system.contrast, palette, scheme };
};

export interface AppearanceSettings {
  contrast: boolean;
  scheme: ColorScheme;
  value: Appearance;
  onChange: (value: Appearance) => void;
}

export const AppearanceControls = ({
  contrast,
  scheme,
  value,
  onChange,
}: AppearanceSettings): React.JSX.Element => (
  <section className="appearance-settings" aria-labelledby="appearance-title">
    <header className="appearance-heading">
      <h3 id="appearance-title">Appearance</h3>
      <div
        className="appearance-modes"
        role="group"
        aria-label="Appearance mode"
      >
        {modes.map((mode) => (
          <button
            aria-pressed={value.mode === mode}
            key={mode}
            onClick={() => {
              onChange({ ...value, mode });
            }}
            type="button"
          >
            {mode}
          </button>
        ))}
      </div>
    </header>
    <p className="appearance-description">
      {contrast
        ? "VS Code High Contrast is active. Your choices are saved for other modes."
        : "Choose a theme for each mode."}
    </p>
    {(["light", "dark"] as const).map((kind) => (
      <section className="appearance-group" key={kind}>
        <h4>
          {kind} theme{" "}
          {!contrast && scheme === kind ? <span>Active</span> : null}
        </h4>
        <div className="appearance-cards">
          {themes[kind].map(({ id, name }) => (
            <button
              aria-pressed={value[kind] === id}
              className="appearance-card"
              key={id}
              onClick={() => {
                onChange({ ...value, [kind]: id });
              }}
              type="button"
            >
              <span
                aria-hidden="true"
                className="appearance-preview"
                data-palette={id}
              >
                <span className="appearance-sidebar">
                  <small>Threads</small>
                  <span>
                    <i>●</i> Fix login
                  </span>
                </span>
                <span className="appearance-thread">
                  <strong>Fix login</strong>
                  <code>
                    <b>const</b> ready = <b>true</b>;
                  </code>
                  <span>
                    Message the agent <i>↑</i>
                  </span>
                </span>
              </span>
              <span className="appearance-caption">
                {name}
                {value[kind] === id ? (
                  <span aria-hidden="true">✓ Selected</span>
                ) : null}
              </span>
            </button>
          ))}
        </div>
      </section>
    ))}
  </section>
);
