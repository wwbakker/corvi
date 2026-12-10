/** The zoom factors the window accepts from its page. Wider than the sizes the page offers
 * (packages/ui-corvi/src/app-root/textSize.ts), and narrow enough that the page stays usable. */
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

export const validZoom = (value: unknown): number | undefined =>
  typeof value === "number" && value >= MIN_ZOOM && value <= MAX_ZOOM ? value : undefined;
