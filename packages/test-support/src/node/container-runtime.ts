/** A stand-in for `docker`/`podman`, for a test that opens a `container` session: it writes down
 * every call it gets in the file `FAKE_RUNTIME_LOG` names and runs a container's command on this
 * machine. It isolates nothing, which is what lets it run where no runtime is. A test run never
 * finds the machine's own runtime (`isolateContainers`), so a test names this one. */
import { join } from "node:path";

/** The stand-in's path, for `CORVI_CONTAINER_RUNTIME`. */
export const standInContainerRuntime = (): string => join(import.meta.dir, "support", "fake-runtime.sh");
