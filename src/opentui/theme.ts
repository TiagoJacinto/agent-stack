/** Local stand-in for termcn's theme hook so copied components keep their colors. */
export interface ConfiguratorTheme {
  readonly colors: {
    readonly accent: string;
    readonly border: string;
    readonly foreground: string;
    readonly mutedForeground: string;
    readonly primary: string;
    readonly selection: string;
  };
}

export const configuratorTheme: ConfiguratorTheme = {
  colors: {
    accent: "#8B5CF6",
    border: "#4B5563",
    foreground: "#FFFFFF",
    mutedForeground: "#9CA3AF",
    primary: "#7C3AED",
    selection: "#7C3AED",
  },
};

export function useTheme(): ConfiguratorTheme {
  return configuratorTheme;
}
