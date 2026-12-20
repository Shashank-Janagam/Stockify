// Canvas fillStyle and strokeStyle need resolved colors. Avoid style reads on each frame.
// Chart datasets are created during render, before the theme attribute updates.
export const darkMarketColors = { gain: "#61b18b", loss: "#e16a48", flat: "#9a9ea0" };

const light = { surface: "#ffffff", panel: "#ffffff", ink: "#111827", muted: "#6b7280", line: "#e2e8f0" };
let dark: typeof light | undefined;

export function chartPalette() {
  const root = document.documentElement;
  if (root.dataset.theme !== "dark") return light;
  if (!dark) {
    const styles = getComputedStyle(root);
    dark = {
      surface: styles.getPropertyValue("--pb-surface").trim(),
      panel: styles.getPropertyValue("--pb-hover").trim(),
      ink: styles.getPropertyValue("--pb-ink").trim(),
      muted: styles.getPropertyValue("--pb-muted").trim(),
      line: styles.getPropertyValue("--pb-edge").trim(),
    };
  }
  return dark;
}
