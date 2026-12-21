export const themeNames = {
  dark: 'Default Dark', light: 'Default Light', system: 'System', black: 'AMOLED Black',
  graphite: 'Minimal Neutral', night: 'Glass Dark', frost: 'Glass Light', neon: 'Cyberpunk',
};
export type Theme = keyof typeof themeNames;
export const themes = Object.keys(themeNames) as Theme[];
export const accents = ['Default', 'Ocean', 'Violet', 'Mint'] as const;
export interface Appearance { accent: number; blur: number; opacity: number; reduce: boolean }
export const defaultAppearance: Appearance = { accent: 0, blur: 18, opacity: 84, reduce: false };
export function applyAppearance(theme: Theme, prefs: Appearance) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.accent = String(prefs.accent);
  root.style.setProperty('--blur', prefs.reduce ? '0px' : prefs.blur + 'px');
  root.style.setProperty('--opacity', prefs.reduce ? '100%' : prefs.opacity + '%');
  root.dataset.reduce = String(prefs.reduce);
}
