/** What a server and a worker on another machine say to each other besides sessions
 * (`@corvi/workers/node/remote`): the framed requests, the worker's answers, and a directory as an
 * archive. */
export {
  rpcPeer,
  RpcError,
  type FrameTransport,
  type RpcHandler,
  type RpcPeer,
  type RpcStreams,
} from "./rpc.ts";
export { workerService, type RemoteEntry, type RemoteExecResult } from "./service.ts";
export {
  packDirectory,
  packedDirectory,
  receiveDirectory,
  unpackDirectory,
  type ArchiveContent,
} from "./archive.ts";
export {
  pairingFile,
  readPairing,
  readRunning,
  runningFile,
  servingStateDir,
  type Pairing,
  type Running,
} from "./pairing.ts";
export {
  forgetHolder,
  heldIn,
  OWN_CORVI,
  poolsAskedFrom,
  servedHolder,
  sharePools,
  type HeldByPool,
  type PlacesHeld,
  type PoolsAnswered,
  type PoolsAsked,
} from "./sharedPools.ts";
export { agentStateRoot, deliveredRoot } from "./layout.ts";
