import { compileAll, type Route } from "../capabilities/routing.ts";
import type { IncludedIntegration } from "../integrations/types.ts";
import { includedIntegrations } from "../integrations/included.ts";
import type {
  Card,
  ChangeTab,
  DashboardWidget,
  ExtensionSetting,
  Page,
  RequestMethod,
  RouteHandler,
  WizardStep,
} from "../integrations/types.ts";

/**
 * The composed integrations, normalized: what the rest of the server reads.
 *
 * The list is fixed at import time by `apps/server/src/integrations/included.ts` — ordinary modules, no
 * discovery, no factories, no second installation path.
 */

/** One integration, as loaded: its description, normalized — the arrays coalesced to empty. */
export type LoadedIntegration = {
  name: string;
  title: string;
  cards: Card[];
  wizardSteps: WizardStep[];
  /** The routes, compiled at import as the listener compiles its own table. */
  routes: Route[];
  /** Pages this integration offers the sidebar. */
  pages: Page[];
  /** Tabs this integration adds to a change's page, in declaration order. A tab id is the tab's
   * identity on the route and the URL, so two integrations cannot both own one: across a
   * workspace's integrations the first in composition order keeps the id, and a later one's is
   * skipped (`changeTabsFor` in ./selectors.ts). */
  changeTabs: ChangeTab[];
  /** Client-drawn widgets this integration adds to a change's dashboard, in declaration order.
   * Widgets carry no address — the page keys them by integration plus id — so duplicates
   * coexist. */
  dashboardWidgets: DashboardWidget[];
  /** The settings the integration declares, for the settings page to render at both scopes. */
  settings: ExtensionSetting[];
};

/** An integration's routes as the listener's kind of table, one entry per path with its methods, and
 * compiled the same way. A method and path declared twice keep the first handler. */
export const compileRoutes = (routes: NonNullable<IncludedIntegration["routes"]>): Route[] => {
  const table: Record<string, Partial<Record<RequestMethod, RouteHandler>>> = {};
  for (const { method, path, handler } of routes) (table[path] ??= {})[method] ??= handler;
  return compileAll(table);
};

const normalize = (ext: IncludedIntegration): LoadedIntegration => ({
  name: ext.name,
  title: ext.title,
  settings: ext.settings ?? [],
  cards: ext.cards ?? [],
  wizardSteps: ext.wizardSteps ?? [],
  routes: compileRoutes(ext.routes ?? []),
  pages: ext.pages ?? [],
  changeTabs: ext.changeTabs ?? [],
  dashboardWidgets: ext.dashboardWidgets ?? [],
});

/** Everything included, in composition order — which is the dashboard's card order and the
 * wizard's step order within a phase. A static composition value, like the list it normalizes:
 * there is no runtime state here to own, and importing it cannot start anything. */
export const loaded: LoadedIntegration[] = includedIntegrations.map(normalize);
