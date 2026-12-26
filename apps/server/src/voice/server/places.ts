/** Where `bun run voice:setup` puts the program and the speech model: with the installed app's own
 * files, so that an update of Corvi leaves them alone. */
import { join } from "node:path";
import { dataDir } from "@corvi/configuration/node";

export const voicePlaces = (): { readonly program: string; readonly model: string } => ({
  program: join(dataDir(), "voice", "whisper-stream"),
  model: join(dataDir(), "voice", "model.bin"),
});
