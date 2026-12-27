/** The Android app's first install, on a phone connected to the server's computer. */
import {
  PhoneInstallSchema,
  PhonesSchema,
  type InstallOnPhoneDto,
  type PhoneInstallDto,
  type PhonesDto,
} from "@corvi/contracts/android-app";

import { type RequestOptions, type Send, request } from "./transport.ts";

export interface PhonesApi {
  /** The connected phones, and how the last install went. */
  readonly list: (options?: RequestOptions) => Promise<PhonesDto>;
  /** Starts an install and answers at once; `list` tells how it goes. */
  readonly install: (input: InstallOnPhoneDto, options?: RequestOptions) => Promise<PhoneInstallDto>;
}

export const makePhonesApi = (send: Send): PhonesApi => ({
  list: async (options) => request(send, "GET", "/android-app/phones", PhonesSchema, options),
  install: async (input, options) =>
    request(send, "POST", "/android-app/install", PhoneInstallSchema, { ...options, body: input }),
});
