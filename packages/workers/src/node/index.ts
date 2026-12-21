/** Node-specific terminal host helpers (Buffer-based OSC status/title/cwd parsers). */
export {
  MAX_OSC_CARRY,
  MAX_OSC_PAYLOAD,
  MAX_TITLE_CARRY,
  MESSAGE_CAP,
  NAME_CAP,
  OSC_INTRO,
  OSC_ST,
  TITLE_CAP,
  parseOsc,
  sanitizeStatus,
  scanTerminal,
  type OscStatus,
} from "./osc.ts";
