/** The settings view and its file: reading what is configured, writing what should be. */
import { SettingsViewSchema, type SettingsViewDto } from "@corvi/contracts/api";
import {
  ContainerVariables,
  type ConfigFileDto,
  type ContainerVariablesDto,
  type SetContainerVariableDto,
} from "@corvi/contracts/config";

import { type RequestOptions, type Send, request } from "./transport.ts";

export interface SettingsApi {
  readonly read: (options?: RequestOptions) => Promise<SettingsViewDto>;
  readonly write: (settings: ConfigFileDto) => Promise<SettingsViewDto>;
  /** Which variables of container profiles have a value in a workspace. */
  readonly containerVariables: (
    workspace: string,
    options?: RequestOptions,
  ) => Promise<ContainerVariablesDto>;
  readonly setContainerVariable: (variable: SetContainerVariableDto) => Promise<ContainerVariablesDto>;
}

export const makeSettingsApi = (send: Send): SettingsApi => ({
  read: async (options) => request(send, "GET", "/settings", SettingsViewSchema, options),
  write: async (settings) => request(send, "PUT", "/settings", SettingsViewSchema, { body: settings }),
  containerVariables: async (workspace, options) =>
    request(
      send,
      "GET",
      `/container-variables?workspace=${encodeURIComponent(workspace)}`,
      ContainerVariables,
      options,
    ),
  setContainerVariable: async (variable) =>
    request(send, "PUT", "/container-variables", ContainerVariables, { body: variable }),
});
