/**
 * Opening the local server the browser side pushes the token to.
 *
 * The usual port sits inside Windows' dynamic range, from which Hyper-V, WSL2
 * and Docker reserve random blocks on every boot; when it lands in one,
 * `listen` fails with `EACCES` and the token never arrives. So the server
 * walks {@link TOKEN_SERVER_PORTS} and keeps the first port it can open, and
 * the browser side finds it through `/health` (`TokenServerLocator`).
 *
 * Shared by the VS Code extension and the TUI, which both own this receiver.
 */
import * as http from "node:http";
import {
  HEALTH_ENDPOINT_PATH,
  TOKEN_SERVER_HOST,
  TOKEN_SERVER_PORTS,
  isTokenServerHealth,
} from "../constants";

/** A candidate port the server could not open, and why. */
export interface TokenServerPortFailure {
  readonly port: number;
  /** Node's error code: `EACCES`, `EADDRINUSE`… */
  readonly code: string;
  readonly message: string;
}

export type TokenServerListenResult =
  /** Listening on `port`; `skipped` lists the ports tried before it. */
  | {
      readonly state: "listening";
      readonly port: number;
      readonly skipped: readonly TokenServerPortFailure[];
    }
  /**
   * Another client of this project (`service`) already listens on `port`:
   * only one process can receive the token, so this one stays out.
   */
  | {
      readonly state: "owned";
      readonly port: number;
      readonly service: string;
      readonly skipped: readonly TokenServerPortFailure[];
    }
  /** No candidate port could be opened. */
  | { readonly state: "unavailable"; readonly skipped: readonly TokenServerPortFailure[] };

export interface TokenServerListenOptions {
  readonly host?: string;
  readonly ports?: readonly number[];
  /**
   * Who answers `/health` on a port that is already taken: its `service`
   * name when it is a client of this project, null otherwise. Replaceable
   * for the tests.
   */
  readonly ownerOf?: (port: number, host: string) => Promise<string | null>;
}

/** How long a taken port gets to answer `/health` before it counts as foreign. */
const OWNER_PROBE_TIMEOUT_MS = 1500;

/**
 * Asks whoever listens on `port` for its `/health`. Plain `http.get`, not
 * `fetch`: a proxy configured in the editor must not get in the way of a
 * loopback request.
 */
export function tokenServerOwner(port: number, host: string): Promise<string | null> {
  return new Promise((resolve) => {
    const request = http.get(
      { host, port, path: HEALTH_ENDPOINT_PATH, timeout: OWNER_PROBE_TIMEOUT_MS },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          // A health answer is a few dozen bytes; anything long is not ours.
          if (body.length < 4096) body += chunk;
        });
        response.on("end", () => {
          try {
            const health: unknown = JSON.parse(body);
            resolve(isTokenServerHealth(health) ? health.service : null);
          } catch {
            resolve(null);
          }
        });
        response.on("error", () => resolve(null));
      },
    );
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve(null));
  });
}

/** One `listen` attempt: null when it worked, the error when it did not. */
function listenOnce(
  server: http.Server,
  port: number,
  host: string,
): Promise<NodeJS.ErrnoException | null> {
  return new Promise((resolve) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.off("listening", onListening);
      resolve(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve(null);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/**
 * Makes `server` listen on the first candidate port it can open.
 *
 * - A port that cannot be opened (`EACCES`: reserved by Windows) is skipped.
 * - A port that is taken (`EADDRINUSE`) is asked who it is: another client of
 *   this project means the receiver already exists, so this one stays out
 *   (`owned`) instead of opening a second one the browser would not look at;
 *   any other program means the port is simply lost, and the next one is tried.
 *
 * Never rejects: the outcome says what happened, and the caller logs it.
 */
export async function listenOnTokenServerPort(
  server: http.Server,
  options: TokenServerListenOptions = {},
): Promise<TokenServerListenResult> {
  const host = options.host ?? TOKEN_SERVER_HOST;
  const ports = options.ports ?? TOKEN_SERVER_PORTS;
  const ownerOf = options.ownerOf ?? tokenServerOwner;
  const skipped: TokenServerPortFailure[] = [];

  for (const port of ports) {
    // One port at a time, in order of preference.
    // eslint-disable-next-line no-await-in-loop
    const error = await listenOnce(server, port, host);
    if (!error) return { state: "listening", port, skipped };

    if (error.code === "EADDRINUSE") {
      const address = (error as { address?: unknown }).address;
      // eslint-disable-next-line no-await-in-loop
      const service = await ownerOf(port, typeof address === "string" && address ? address : host);
      if (service) return { state: "owned", port, service, skipped };
    }
    skipped.push({ port, code: error.code ?? "UNKNOWN", message: error.message });
  }
  return { state: "unavailable", skipped };
}
