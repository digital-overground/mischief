export const themes = {
  dark: [
    { id: "tokyo-night-storm", name: "Compacted Context" },
    { id: "dusk", name: "You’re Absolutely Right" },
    { id: "abyssal-trench", name: "Tech Debt" },
    { id: "cathode-amber", name: "Quota Reset" },
    { id: "nocturne-rose", name: "Known Issue" },
  ],
  light: [
    { id: "daylight", name: "Hard Stop" },
    { id: "sandstone", name: "For Visibility" },
    { id: "merino-light", name: "Circle Back" },
    { id: "glacier-mint", name: "Parking Lot" },
    { id: "lavender-postcard", name: "Human in the Loop" },
  ],
} as const;

export const modes = ["system", "light", "dark"] as const;
export type ColorScheme = keyof typeof themes;
export interface Appearance {
  mode: (typeof modes)[number];
  light: (typeof themes.light)[number]["id"];
  dark: (typeof themes.dark)[number]["id"];
}

export const defaultAppearance: Appearance = {
  dark: "tokyo-night-storm",
  light: "daylight",
  mode: "system",
};

export const resolveAppearance = (value: unknown): Appearance => {
  if (typeof value !== "object" || value === null) {
    return defaultAppearance;
  }
  return {
    dark:
      themes.dark.find(({ id }) => "dark" in value && id === value.dark)?.id ??
      defaultAppearance.dark,
    light:
      themes.light.find(({ id }) => "light" in value && id === value.light)
        ?.id ?? defaultAppearance.light,
    mode:
      modes.find((mode) => "mode" in value && mode === value.mode) ??
      defaultAppearance.mode,
  };
};

export const vscodeAppearance = (classes: DOMTokenList) => ({
  contrast:
    classes.contains("vscode-high-contrast") ||
    classes.contains("vscode-high-contrast-light"),
  scheme:
    classes.contains("vscode-light") ||
    classes.contains("vscode-high-contrast-light")
      ? ("light" as const)
      : ("dark" as const),
});
