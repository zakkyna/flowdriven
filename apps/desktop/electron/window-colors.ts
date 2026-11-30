export const WINDOW_BACKGROUND = { light: "#f6f7fc", dark: "#0f1122" } as const;
export function windowBackground(dark: boolean): string {
  return dark ? WINDOW_BACKGROUND.dark : WINDOW_BACKGROUND.light;
}
