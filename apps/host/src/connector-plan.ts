import { isAbsolute, relative, resolve, sep } from "node:path";
import { type ConnectorRunRequest, type ConnectorSettingValues, type RunConnectorMessage } from "@orca/protocol";
import { egressNetworkName, egressProxyUrl, NO_NEW_PRIVILEGES, proxyEnv } from "./docker.js";

// Plan of one connector run: the `docker run` arguments and the environment of the docker client process. A connector runs in its own
// container of the runner image, never in the server and never in a runner. Pure (the folder check gets `realpath` injected) so that the
// construction is testable without Docker.

/** Label by which the host recognizes connector containers. */
export const LABEL_CONNECTOR = "orca.connector";
export const LABEL_CONNECTOR_RUN = "orca.connector-run";
/** Start of the connector runtime in the runner image (packages/connectors, see images/runner/Dockerfile). */
export const CONNECTOR_ENTRYPOINT = "node";
export const CONNECTOR_SCRIPT = "/opt/orca/connectors/dist/main.js";
/** Folder in the container under which host folders appear (read-only), one per `path` setting. */
export const CONNECTOR_MOUNT_DIR = "/orca/mounts";
/** Names of the variables with which the container gets request, secrets and package; their values never appear in an argument list. */
export const ENV_REQUEST = "ORCA_CONNECTOR_REQUEST";
export const ENV_SECRETS = "ORCA_CONNECTOR_SECRETS";
export const ENV_PACKAGE = "ORCA_CONNECTOR_PACKAGE";

export function connectorContainerName(runId: string): string {
  return `orca-connector-${runId}`;
}

export interface ConnectorPlanOptions {
  /** The runner image, also used for connectors. */
  readonly image: string;
  /** `uid:gid` of the host user (not on Windows). */
  readonly user: string | undefined;
  /** Folders of this host that connectors may read (`connectorRoots` of the configuration); empty = none. */
  readonly roots: readonly string[];
  /** Resolves symbolic links; `undefined` if the path does not exist. */
  readonly realpath: (path: string) => string | undefined;
}

export interface ConnectorRunPlan {
  readonly containerName: string;
  /** Arguments of `docker run` (without the `docker` itself). */
  readonly args: readonly string[];
  /** Environment variables for the `docker` process (they carry request, secrets and package into the container). */
  readonly env: Readonly<Record<string, string>>;
  /** The allowlist proxy to start before the container (`allowlist` network), otherwise `undefined`. */
  readonly egress: { readonly allow: readonly string[] } | undefined;
  /** Host folders mounted read-only, for the log. */
  readonly mounts: readonly { readonly key: string; readonly hostPath: string }[];
}

export type ConnectorPlanResult = { readonly ok: true; readonly plan: ConnectorRunPlan } | { readonly ok: false; readonly error: string };

/** Whether `path` is `root` or below it. */
export function isInside(root: string, path: string): boolean {
  const difference = relative(root, path);
  return difference === "" || (!difference.startsWith(`..${sep}`) && difference !== ".." && !isAbsolute(difference));
}

/** The host folder for a `path` setting: absolute, below a configured root, with symbolic links resolved. */
export function connectorFolder(value: string, options: Pick<ConnectorPlanOptions, "roots" | "realpath">): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: string } {
  if (options.roots.length === 0) {
    return { ok: false, error: "This host has no folders enabled for connectors. Add the folder to `connectorRoots` in the host configuration." };
  }
  if (!isAbsolute(value)) {
    return { ok: false, error: `"${value}" is not an absolute folder.` };
  }
  const real = options.realpath(resolve(value));
  if (real === undefined) {
    return { ok: false, error: `The folder "${value}" does not exist on this host.` };
  }
  const allowed = options.roots.some((root) => {
    const realRoot = options.realpath(resolve(root));
    return realRoot !== undefined && isInside(realRoot, real);
  });
  return allowed ? { ok: true, path: real } : { ok: false, error: `The folder "${value}" is not inside one of this host's \`connectorRoots\`.` };
}

/** Plan of a run: security options, limits, network, read-only folder mounts, and the values that go in by environment. */
export function planConnectorRun(message: RunConnectorMessage, options: ConnectorPlanOptions): ConnectorPlanResult {
  const containerName = connectorContainerName(message.runId);
  const settings: Record<string, ConnectorSettingValues[string]> = { ...message.settings };
  const mounts: { key: string; hostPath: string }[] = [];
  for (const key of message.pathKeys) {
    const value = message.settings[key];
    if (typeof value !== "string") {
      return { ok: false, error: `The setting "${key}" is not a folder.` };
    }
    const folder = connectorFolder(value, options);
    if (!folder.ok) {
      return { ok: false, error: folder.error };
    }
    mounts.push({ key, hostPath: folder.path });
    settings[key] = `${CONNECTOR_MOUNT_DIR}/${key}`;
  }
  const request: ConnectorRunRequest = { connectorId: message.connector.id, mode: message.mode, settings, cursor: message.cursor, limit: message.limit };
  const args: string[] = [
    "run",
    "--rm",
    "--init",
    "--name",
    containerName,
    "--label",
    `${LABEL_CONNECTOR}=true`,
    "--label",
    `${LABEL_CONNECTOR_RUN}=${message.runId}`,
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=256m",
    "--cap-drop",
    "ALL",
    "--security-opt",
    NO_NEW_PRIVILEGES,
    "--memory",
    "1g",
    "--memory-swap",
    "1g",
    "--cpus",
    "1",
    "--pids-limit",
    "256",
  ];
  if (options.user !== undefined) {
    args.push("--user", options.user);
  }
  const env: Record<string, string> = {
    [ENV_REQUEST]: JSON.stringify(request),
    [ENV_SECRETS]: JSON.stringify(message.secrets),
    [ENV_PACKAGE]: JSON.stringify(message.connector.package),
  };
  // Values only through the process environment of the docker client: `--env NAME` without a value takes it from there.
  for (const name of [ENV_REQUEST, ENV_SECRETS, ENV_PACKAGE]) {
    args.push("--env", name);
  }
  args.push("--env", "HOME=/tmp");
  let egress: ConnectorRunPlan["egress"];
  switch (message.network.mode) {
    case "none":
      args.push("--network", "none");
      break;
    case "allowlist": {
      egress = { allow: message.network.allow };
      args.push("--network", egressNetworkName(message.runId));
      for (const [name, value] of Object.entries(proxyEnv(egressProxyUrl(message.runId)))) {
        args.push("--env", `${name}=${value}`);
      }
      // Node's fetch only follows the proxy variables with this switch.
      args.push("--env", "NODE_USE_ENV_PROXY=1");
      break;
    }
    case "open":
      break;
  }
  for (const mount of mounts) {
    args.push("--volume", `${mount.hostPath}:${CONNECTOR_MOUNT_DIR}/${mount.key}:ro`);
  }
  args.push("--entrypoint", CONNECTOR_ENTRYPOINT, options.image, CONNECTOR_SCRIPT);
  return { ok: true, plan: { containerName, args, env, egress, mounts } };
}
