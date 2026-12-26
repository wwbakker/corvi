/** Makes a change on a running Corvi server, for the scripts that fill an instance of their own. */
import type { CreateChangeBodyDto } from "@corvi/contracts/api";

/** Create a change over the API, as the app does. Rejects when the server refuses it, and also when the
 * change is made but a part of it is not: a checkout that failed is only reported in the answer. */
export const createChange = async (url: string, body: CreateChangeBodyDto): Promise<void> => {
  const name = body.id ?? body.title ?? "a change";
  const response = await fetch(`${url}/api/changes`, { method: "POST", body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`creating ${name} failed: ${response.status} ${await response.text()}`);
  const { provision = [] } = (await response.json()) as {
    readonly provision?: readonly {
      readonly integration: string;
      readonly ok: boolean;
      readonly error?: string;
    }[];
  };
  const failed = provision.find((step) => !step.ok);
  if (failed !== undefined)
    throw new Error(`provisioning ${name} failed in ${failed.integration}: ${failed.error ?? ""}`);
};
