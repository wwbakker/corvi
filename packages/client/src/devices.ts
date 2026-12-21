/** Device identity and pairing operations. */
import {
  DeviceSessionResponseSchema,
  DevicesResponseSchema,
  PairDeviceResponseSchema,
  PairingCodeResponseSchema,
  RedeemPairingCodeResponseSchema,
  RevokeDeviceResponseSchema,
  type DeviceSessionResponseDto,
  type DeviceViewDto,
  type PairDeviceRequestDto,
  type PairDeviceResponseDto,
  type PairingCodeResponseDto,
  type RedeemPairingCodeRequestDto,
  type RedeemPairingCodeResponseDto,
  type RevokeDeviceResponseDto,
} from "@corvi/contracts/devices";

import { type RequestOptions, type Send, request } from "./transport.ts";

export interface DevicesApi {
  /** The bootstrap check: whether this origin is the local listener, and which device is signed
   * in on the external one. An unauthenticated external request is a 401. */
  readonly session: (options?: RequestOptions) => Promise<DeviceSessionResponseDto>;
  /** Mint a short-lived, single-use pairing code for the host to show. */
  readonly createPairingCode: (options?: RequestOptions) => Promise<PairingCodeResponseDto>;
  /** A code that pairs a worker: a machine that runs sessions, and may do nothing else here. */
  readonly createWorkerPairingCode: (options?: RequestOptions) => Promise<PairingCodeResponseDto>;
  /** Pair this browser: redeems the code through the cookie-only path, which never returns the
   * raw token to page JavaScript. */
  readonly pair: (input: PairDeviceRequestDto, options?: RequestOptions) => Promise<PairDeviceResponseDto>;
  /** Redeem a code for the raw token. The gateway and CLI use this; the page does not. */
  readonly redeem: (
    input: RedeemPairingCodeRequestDto,
    options?: RequestOptions,
  ) => Promise<RedeemPairingCodeResponseDto>;
  /** The devices paired to this server. */
  readonly list: (options?: RequestOptions) => Promise<DeviceViewDto[]>;
  /** Revoke a device; it may no longer authenticate. */
  readonly revoke: (id: string, options?: RequestOptions) => Promise<RevokeDeviceResponseDto>;
}

export const makeDevicesApi = (send: Send): DevicesApi => ({
  session: async (options) => request(send, "GET", "/devices/session", DeviceSessionResponseSchema, options),
  createPairingCode: async (options) =>
    request(send, "POST", "/devices/pairing-codes", PairingCodeResponseSchema, options),
  createWorkerPairingCode: async (options) =>
    request(send, "POST", "/devices/pairing-codes", PairingCodeResponseSchema, {
      body: { role: "worker" },
      ...options,
    }),
  pair: async (input, options) =>
    request(send, "POST", "/devices/pair", PairDeviceResponseSchema, { body: input, ...options }),
  redeem: async (input, options) =>
    request(send, "POST", "/devices/pairing-codes/redeem", RedeemPairingCodeResponseSchema, {
      body: input,
      ...options,
    }),
  list: async (options) => (await request(send, "GET", "/devices", DevicesResponseSchema, options)).devices,
  revoke: async (id, options) =>
    request(send, "DELETE", `/devices/${encodeURIComponent(id)}`, RevokeDeviceResponseSchema, options),
});
