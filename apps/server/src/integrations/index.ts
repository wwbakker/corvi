// `loaded.ts` before `included.ts`: some included integrations reach back through the change
// module to `selectors.ts`, which reads `loaded`, so entering `included` first would leave
// `loaded` reading an uninitialized binding. The cycle:
//   loaded -> included -> leftovers/server -> change/server/index -> start -> tickets -> selectors -> loaded
// with a second bridge through git/index -> change/provisioning -> lifecycle-layer ->
// terminals/server/index -> windows -> change/server/index.
import "./loaded.ts";
import type { Config } from "@corvi/configuration/config";
import { unknownIntegrationNames } from "./included.ts";

/**
 * The included integrations' public face: the composed list (apps/server/src/integrations/included.ts) and
 * the queries, effects and dispatcher the rest of the server imports. There is no loader: the
 * modules are ordinary code, imported once, and a workspace's `extensions` list decides which
 * of them apply to it.
 *
 * The host answers the core's one question — which integrations exist for this workspace — with
 * a plain filtered list. There are no singleton slots and no arbitration: contributions are
 * additive, and enablement is per request, read live from the config, which is why toggling an
 * integration on the settings page takes effect at once.
 *
 * Contributed handlers are Effects (apps/server/src/integrations/types.ts). The host runs each one inside
 * `capabilitiesLayer(workspaceOf(change), name)` — the request's workspace, the four services
 * and the name-bound `ExtensionStore` — so an integration's requirements arrive through the R
 * channel, with no ambient state and no bridging layer.
 */

/** Warn once at startup about unknown integration names in hand-edited workspace config. */
export const warnUnknownIntegrations = (config: Config): void => {
  for (const workspace of config.workspaces) {
    for (const name of unknownIntegrationNames(workspace.settings?.extensions)) {
      console.error(`workspace "${workspace.id}" enables "${name}", which is not an included integration`);
    }
  }
};

// The public surface: every symbol the rest of the server imports from here, whichever module
// implements it.
export { loaded, type CompiledRoute, type LoadedIntegration } from "./loaded.ts";
export {
  cardForExtension,
  cardsFor,
  changeTabsFor,
  extensionsFor,
  pagesFor,
  widgetsFor,
  wizardStepsFor,
  type ChangeTabInfo,
  type DashboardWidgetInfo,
  type PageInfo,
  type WizardStepInfo,
} from "./selectors.ts";
export { repoStatusOf, runCard, statusOne } from "./effects.ts";
export { dispatchIntegrationRoute } from "./dispatch.ts";
