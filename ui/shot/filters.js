export const FILTERS = [
  { id: "vivid", name: () => t("Vivid"), look: { contrast: 14, saturation: 18, vibrance: 28 } },
  { id: "punch", name: () => t("Punch"), look: { contrast: 34, highlights: 10, shadows: -12, saturation: 10, sharpness: 25 } },
  { id: "crisp", name: () => t("Crisp"), look: { contrast: 10, shadows: 14, vibrance: 14, sharpness: 55 } },
  { id: "warm", name: () => t("Warm"), look: { temperature: 34, contrast: 8, vibrance: 14, light: [0.03, 0.012, 0] } },
  { id: "cool", name: () => t("Cool"), look: { temperature: -34, contrast: 8, vibrance: 8, dark: [0, 0.008, 0.03] } },
  { id: "cinema", name: () => t("Cinema"), look: { contrast: 22, saturation: -8, shadows: -8, dark: [-0.03, 0.02, 0.05], light: [0.06, 0.025, -0.04], vignette: 28 } },
  { id: "neon", name: () => t("Neon"), look: { contrast: 18, saturation: 26, vibrance: 30, tint: 22, temperature: -14, dark: [0.02, -0.01, 0.06] } },
  { id: "night", name: () => t("Night"), look: { exposure: -22, contrast: 16, temperature: -26, saturation: -12, vignette: 34 } },
  { id: "faded", name: () => t("Faded"), look: { fade: 75, contrast: -8, saturation: -18, light: [0.012, 0.008, 0] } },
  { id: "vintage", name: () => t("Vintage"), look: { fade: 48, temperature: 22, saturation: -22, dark: [0.02, 0.005, -0.012], light: [0.04, 0.02, -0.04], grain: 24, vignette: 22 } },
  { id: "mono", name: () => t("Mono"), look: { saturation: -100, contrast: 10 } },
  { id: "noir", name: () => t("Noir"), look: { saturation: -100, contrast: 52, shadows: -22, vignette: 40, grain: 18 } },
];

const KEY = "glint.shot.filters";
export const ownFilters = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
export const keepFilters = (list) => localStorage.setItem(KEY, JSON.stringify(list));
