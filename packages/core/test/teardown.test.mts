/**
 * Teardown-signal tests for the shared contract (external review rounds 8-10):
 * the runner settling is NOT proof the upstream operation is dead, so each turn
 * exposes a `teardown` promise (and, since round 10, an idempotent `hardCancel`)
 * through the `onTurnHandle` option (see CopilotTurnHandle in
 * src/bizchat/client.ts). These tests run streamCopilotTurn /
 * streamCopilotTurnWithRetry against a local mock SignalR server that speaks
 * the real handshake + frame protocol:
 *
 *   round 8/9 (regression keeps):
 *   1. cancel -> stop-ack                      -> teardown RESOLVES (on the ack)
 *   2. cancel -> no ack, socket open past grace -> teardown REJECTS
 *   3. normal completion                       -> teardown RESOLVES (socket close)
 *   4. stopSignal early success, no ack        -> runner RESOLVES, teardown REJECTS later
 *   5. streamCopilotTurnWithRetry              -> one wrapper handle; teardown resolves
 *                                                  when every attempt's socket is closed
 *
 *   round 10 (workstream C):
 *   C1 6. pre-aborted signal                   -> settled rejects, teardown RESOLVES,
 *                                                  no socket ever opened
 *      7. abort during image upload            -> settled rejects, teardown RESOLVES,
 *                                                  no socket ever opened
 *      8. WebSocket constructor throw          -> settled rejects, teardown RESOLVES
 *   C2 9. foreign stop-ack (wrong invocationId) -> must NOT resolve teardown; the
 *                                                  watchdog rejection stands
 *   C3 10. watchdog rejection is authoritative: the socket is force-closed, a
 *                                                  later close does not resolve teardown,
 *                                                  hardCancel after rejection is a no-op
 *      11. hardCancel on a live turn (double call) -> runner cancelled, socket killed,
 *                                                  no stop frame, teardown resolves
 *   C4 12. retry: attempt 1 lingers past its grace while attempt 2 runs ->
 *                                                  wrapper teardown REJECTS
 *      13. wrapper hardCancel (double call)     -> the attempt's transport dies,
 *                                                  wrapper teardown resolves
 *
 * Grace-dependent tests use the `stopGraceMs` test seam (hundreds of ms)
 * instead of waiting out the real 2 s STOP_GRACE_MS.
 *
 * Run: node --experimental-strip-types --import ./test/register.mjs test/teardown.test.mts
 */
import http from "node:http";
import { WebSocketServer } from "ws";
import assert from "node:assert/strict";
import {
  streamCopilotTurn,
  streamCopilotTurnWithRetry,
  CopilotClientError,
  CopilotTeardownTimeoutError,
  type CopilotTurnHandle,
} from "../src/bizchat/index.ts";
import type { CopilotProfile } from "../src/bizchat/profile.ts";

const RS = String.fromCharCode(0x1e);

function b64url(o: unknown): string {
  return Buffer.from(JSON.stringify(o))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fakeJwt(extra: Record<string, unknown> = {}): string {
  const payload = {
    aud: "https://substrate.office.com/sydney",
    oid: "user-oid",
    tid: "tenant-tid",
    upn: "someone@contoso.com",
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...extra,
  };
  return `${b64url({ alg: "none", typ: "JWT" })}.${b64url(payload)}.sig`;
}

/** Host+path of a local mock BizChat server, for `endpointBase`. */
function mockBase(port: number): string {
  return `ws://127.0.0.1:${port}/m365Copilot/Chathub`;
}

function makeProfile(port: number): CopilotProfile {
  return {
    version: 1,
    accessToken: fakeJwt(),
    endpoint: `ws://127.0.0.1:${port}/m365Copilot/Chathub/o@t?access_token=old&source=officeweb`,
    origin: "https://m365.cloud.microsoft",
    userAgent: "Mozilla/5.0 test",
    invocationTemplate: { tone: "magic", message: { author: "user", messageType: "Chat" } },
    invocationType: 4,
    claims: { oid: "o", tid: "t", exp: Math.floor(Date.now() / 1000) + 3600 },
    capturedAt: new Date().toISOString(),
  };
}

function botUpdate(messages: unknown[]): string {
  return JSON.stringify({ type: 1, target: "update", arguments: [{ messages }] }) + RS;
}

type Reply = "partial" | "end-of-request";
type StopBehavior = "ack" | "ignore" | "foreign-ack";

interface MockServer {
  port: number;
  close: () => void;
  stops: () => number;
  connections: () => number;
  /** Server-side socket 'close' events (the client killed the transport). */
  serverCloses: () => number;
  lastCloseAt: () => number | null;
  foreignAcks: () => number;
  lastForeignAckAt: () => number | null;
}

/**
 * A mock BizChat server (HTTP + WebSocket upgrade on one port, so the image
 * UploadFile endpoint can be hung for the upload-abort test). `reply` controls
 * what the chat invocation gets: "partial" streams one text update and keeps
 * generating (no end marker), so a cancel still has a live upstream operation
 * to stop; "end-of-request" finishes the turn normally. `stop` controls the
 * answer to the stop frame: "ack" echoes a completion with the stop frame's
 * own invocationId (the real server's behavior), "ignore" keeps the socket
 * open and says nothing, "foreign-ack" sends a completion for the CHAT
 * invocation (id "0") instead, a stale/foreign ack that must not confirm
 * teardown. `failFirstConnection` closes the first socket right after the
 * handshake ack, without any chat content (a retryable failure).
 * `handshakeErrorFirstConnection` answers the first handshake with an error
 * frame: the client fails retryably AFTER the handshake completed, so its
 * cleanup sends a stop frame on a still-open socket (the lingering-attempt
 * scenario for the retry test).
 */
function startMockServer(options: {
  reply: Reply;
  stop: StopBehavior;
  failFirstConnection?: boolean;
  handshakeErrorFirstConnection?: boolean;
  hangUploads?: boolean;
  onUploadStart?: () => void;
}): Promise<MockServer> {
  return new Promise((resolve) => {
    let stops = 0;
    let connections = 0;
    let serverCloses = 0;
    let lastCloseAt: number | null = null;
    let foreignAcks = 0;
    let lastForeignAckAt: number | null = null;

    const httpServer = http.createServer((req, res) => {
      if (options.hangUploads && req.method === "POST" && req.url?.includes("/UploadFile")) {
        options.onUploadStart?.();
        // Never respond; the client aborts the fetch. Clean up when it does.
        req.on("close", () => {
          try {
            res.destroy();
          } catch {
            /* ignore */
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const wss = new WebSocketServer({ server: httpServer });

    wss.on("connection", (socket) => {
      connections++;
      const index = connections;
      const failThisOne = options.failFirstConnection === true && index === 1;
      const handshakeErrorThisOne = options.handshakeErrorFirstConnection === true && index === 1;
      let handshaken = false;
      socket.on("close", () => {
        serverCloses++;
        lastCloseAt = Date.now();
      });
      socket.on("message", (data) => {
        for (const chunk of data.toString().split(RS)) {
          if (!chunk) continue;
          const frame = JSON.parse(chunk);

          if (!handshaken) {
            // handshake request {protocol,version}
            handshaken = true;
            if (handshakeErrorThisOne) {
              socket.send(JSON.stringify({ error: "mock handshake refusal" }) + RS);
            } else {
              socket.send("{}" + RS); // ack
            }
            if (failThisOne) setTimeout(() => socket.close(), 5);
            continue;
          }

          if (frame.target === "Metrics") continue;

          if (frame.target === "stop") {
            stops++;
            if (options.stop === "ack") {
              // The server's completion for the stop invocation is its ack;
              // it echoes the invocationId the stop frame carried.
              socket.send(JSON.stringify({ type: 3, invocationId: frame.invocationId }) + RS);
            } else if (options.stop === "foreign-ack") {
              // A completion for the CHAT invocation (id "0"), not for the
              // stop invocation: stale/foreign, must not confirm teardown.
              foreignAcks++;
              lastForeignAckAt = Date.now();
              socket.send(JSON.stringify({ type: 3, invocationId: "0" }) + RS);
            }
            continue;
          }

          if (frame.target === "chat" && !failThisOne && !handshakeErrorThisOne) {
            setTimeout(() => {
              socket.send(botUpdate([{ author: "bot", text: "Hola" }]));
              if (options.reply === "end-of-request") {
                socket.send(botUpdate([{ author: "bot", messageType: "EndOfRequest" }]));
              }
            }, 5);
          }
        }
      });
    });

    httpServer.listen(0, "127.0.0.1", () => {
      const addr = httpServer.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        close: () => {
          wss.close();
          httpServer.closeAllConnections();
          httpServer.close();
        },
        stops: () => stops,
        connections: () => connections,
        serverCloses: () => serverCloses,
        lastCloseAt: () => lastCloseAt,
        foreignAcks: () => foreignAcks,
        lastForeignAckAt: () => lastForeignAckAt,
      });
    });
  });
}

/** Race a promise against a timeout so a regression fails instead of hanging. */
function within<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout waiting for ${label}`)), ms),
    ),
  ]);
}

/** Poll a condition (server-side observations) until it holds or time runs out. */
async function waitFor(condition: () => boolean, ms: number, label: string): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The rejection value of a promise, or null when it fulfills. */
function rejectionOf(promise: Promise<void>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

/** A stop grace small enough for tests, with margin over the timing asserts. */
const TEST_GRACE_MS = 400;

async function testCancelStopAckResolvesTeardown() {
  const server = await startMockServer({ reply: "partial", stop: "ack" });
  const controller = new AbortController();
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: controller.signal,
    callbacks: {
      onText: () => controller.abort(), // cancel on the first token
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  assert.ok(handle, "onTurnHandle did not fire");
  const settledError = await within(rejectionOf(handle.settled), 5000, "settled");
  assert.ok(settledError instanceof CopilotClientError);
  assert.equal((settledError as Error).message, "__CANCELLED__");
  await assert.rejects(within(runner, 5000, "runner promise"), /__CANCELLED__/);
  // The stop frame went out and the server acked it with the stop invocation's
  // own id: teardown resolves on the correlated ack.
  await within(handle.teardown, 5000, "teardown after stop-ack");
  assert.equal(server.stops(), 1, "server never received the stop frame");
  server.close();
  console.log("  ✓ cancel -> stop-ack -> teardown resolves (runner rejected __CANCELLED__)");
}

async function testCancelNoAckRejectsTeardown() {
  const server = await startMockServer({ reply: "partial", stop: "ignore" });
  const controller = new AbortController();
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: controller.signal,
    stopGraceMs: TEST_GRACE_MS,
    callbacks: {
      onText: () => controller.abort(),
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  // The returned promise is the async function's own adopting promise over
  // handle.settled; a caller that only uses the handle must still handle it.
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  const settledError = await within(rejectionOf(handle.settled), 5000, "settled");
  assert.equal((settledError as Error).message, "__CANCELLED__");
  const settledAt = Date.now();
  // No ack and the socket stays open: the stop grace expires and teardown
  // REJECTS.
  const teardownError = await within(rejectionOf(handle.teardown), 5000, "teardown rejection");
  assert.ok(
    teardownError instanceof CopilotTeardownTimeoutError,
    `expected CopilotTeardownTimeoutError, got ${String(teardownError)}`,
  );
  // The runner settled on its own, long before the grace expired, and its
  // outcome is untouched by the teardown rejection.
  assert.ok(
    Date.now() - settledAt >= TEST_GRACE_MS - 100,
    "teardown rejected before the stop grace could expire",
  );
  assert.ok(!(settledError instanceof CopilotTeardownTimeoutError));
  assert.equal(server.stops(), 1, "server never received the stop frame");
  server.close();
  console.log("  ✓ cancel -> no ack + open past grace -> teardown rejects");
}

async function testNormalCompletionResolvesTeardown() {
  const server = await startMockServer({ reply: "end-of-request", stop: "ack" });
  let handle: CopilotTurnHandle | undefined;
  let text = "";
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    callbacks: {
      onText: (delta) => {
        text += delta;
      },
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  assert.ok(handle, "onTurnHandle did not fire");
  await within(handle.settled, 5000, "settled");
  await within(runner, 5000, "runner promise");
  assert.equal(text, "Hola");
  // Uncancelled completion: no stop frame, teardown resolves when the
  // socket closes.
  await within(handle.teardown, 5000, "teardown after normal completion");
  assert.equal(server.stops(), 0, "a stop frame was sent on normal completion");
  server.close();
  console.log("  ✓ normal completion -> teardown resolves on socket close (no stop frame)");
}

async function testTeardownRejectionDoesNotTouchRunner() {
  // Early success through stopSignal: the runner RESOLVES, the stop frame
  // goes out, no ack arrives, and teardown REJECTS at the grace expiry.
  // The runner's resolved outcome must stand.
  const server = await startMockServer({ reply: "partial", stop: "ignore" });
  const stopController = new AbortController();
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    stopSignal: stopController.signal,
    stopGraceMs: TEST_GRACE_MS,
    callbacks: {
      onText: () => stopController.abort(), // end the turn early, successfully
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  await within(handle.settled, 5000, "settled (early success)");
  const teardownError = await within(rejectionOf(handle.teardown), 5000, "teardown rejection");
  assert.ok(
    teardownError instanceof CopilotTeardownTimeoutError,
    `expected CopilotTeardownTimeoutError, got ${String(teardownError)}`,
  );
  // The runner still stands resolved: the teardown rejection did not settle
  // it early, resolve it, or re-reject it.
  const settledError = await rejectionOf(handle.settled);
  assert.equal(settledError, null, "the runner was re-rejected by the teardown rejection");
  assert.equal(server.stops(), 1, "server never received the stop frame");
  server.close();
  console.log("  ✓ teardown rejection leaves the runner's outcome untouched");
}

async function testRetryWrapperHandle() {
  // First connection fails retryably (clean close, no content), the retry
  // succeeds. The wrapper exposes ONE handle: settled fulfills with the
  // retry's outcome and teardown resolves once every attempt's socket is
  // confirmed closed.
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ack",
    failFirstConnection: true,
  });
  let handle: CopilotTurnHandle | undefined;
  let text = "";
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    retryDelayMs: 10,
    callbacks: {
      onText: (delta) => {
        text += delta;
      },
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  assert.ok(handle, "onTurnHandle did not fire");
  await within(handle.settled, 8000, "wrapper settled");
  await within(runner, 8000, "wrapper runner promise");
  assert.equal(text, "Hola");
  assert.equal(server.connections(), 2, "expected exactly one retry");
  await within(handle.teardown, 8000, "wrapper teardown");
  server.close();
  console.log("  ✓ streamCopilotTurnWithRetry -> one handle, teardown after every attempt closed");
}

// ------------------------------------------------------------------ round 10, C1

async function testPreAbortedSignalSettlesBothPromises() {
  // C1: a signal aborted before the call exits before the socket exists.
  // settled rejects as today; teardown RESOLVES immediately (no transport),
  // and no connection ever reaches the server.
  const server = await startMockServer({ reply: "partial", stop: "ack" });
  const controller = new AbortController();
  controller.abort();
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: controller.signal,
    callbacks: { onText: () => {} },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  const settledError = await within(rejectionOf(handle.settled), 2000, "settled");
  assert.equal((settledError as Error).message, "__CANCELLED__");
  await within(handle.teardown, 2000, "teardown (pre-socket exit)");
  assert.equal(server.connections(), 0, "a socket was opened despite the pre-aborted signal");
  server.close();
  console.log("  ✓ C1 pre-aborted signal -> settled rejects, teardown resolves, no socket");
}

async function testUploadAbortSettlesBothPromises() {
  // C1: the signal aborts while an image upload is in flight. The upload
  // phase ends, the pre-socket exit fires: settled rejects, teardown
  // RESOLVES, and the WebSocket is never opened.
  const controller = new AbortController();
  const server = await startMockServer({
    reply: "partial",
    stop: "ack",
    hangUploads: true,
    onUploadStart: () => controller.abort(),
  });
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: controller.signal,
    images: [{ mimeType: "image/png", data: new Uint8Array([1, 2, 3, 4]) }],
    callbacks: { onText: () => {} },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  const settledError = await within(rejectionOf(handle.settled), 5000, "settled");
  assert.equal((settledError as Error).message, "__CANCELLED__");
  await within(handle.teardown, 2000, "teardown (upload abort)");
  assert.equal(server.connections(), 0, "a socket was opened despite the upload abort");
  assert.equal(server.stops(), 0, "a stop frame was sent without a socket");
  server.close();
  console.log("  ✓ C1 abort during upload -> settled rejects, teardown resolves, no socket");
}

async function testConstructorThrowSettlesBothPromises() {
  // C1: the WebSocket constructor throws synchronously (invalid URL). The
  // socket never existed: settled rejects with that error, teardown RESOLVES.
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurn({
    profile: makeProfile(1),
    endpointBase: "ws://bad host/x", // a space in the host: new URL() throws
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    callbacks: { onText: () => {} },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  const settledError = await within(rejectionOf(handle.settled), 2000, "settled");
  assert.ok(settledError instanceof Error, "settled did not reject with an Error");
  assert.match((settledError as Error).message, /Invalid URL/);
  await within(handle.teardown, 2000, "teardown (constructor throw)");
  await assert.rejects(within(runner, 2000, "runner promise"), /Invalid URL/);
  console.log("  ✓ C1 WebSocket constructor throw -> settled rejects, teardown resolves");
}

// ------------------------------------------------------------------ round 10, C2

async function testForeignStopAckDoesNotResolveTeardown() {
  // C2: after the stop frame, the server sends a completion for the CHAT
  // invocation (invocationId "0"), not for the stop invocation ("1"). That
  // foreign ack must NOT resolve teardown and must NOT close the socket; the
  // watchdog rejection at the grace expiry stands.
  const server = await startMockServer({ reply: "partial", stop: "foreign-ack" });
  const controller = new AbortController();
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: controller.signal,
    stopGraceMs: TEST_GRACE_MS,
    callbacks: {
      onText: () => controller.abort(),
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  const settledError = await within(rejectionOf(handle.settled), 5000, "settled");
  assert.equal((settledError as Error).message, "__CANCELLED__");
  const cancelledAt = Date.now();
  const teardownError = await within(rejectionOf(handle.teardown), 5000, "teardown rejection");
  assert.ok(
    teardownError instanceof CopilotTeardownTimeoutError,
    `expected CopilotTeardownTimeoutError (foreign ack must not resolve), got ${String(teardownError)}`,
  );
  // The rejection came at the grace expiry, not on the foreign ack.
  assert.ok(
    Date.now() - cancelledAt >= TEST_GRACE_MS - 100,
    "teardown settled before the stop grace could expire (foreign ack resolved it?)",
  );
  assert.equal(server.foreignAcks(), 1, "server never sent the foreign ack");
  assert.equal(server.stops(), 1, "server never received the stop frame");
  // The socket was closed only by the watchdog's force-close, well after the
  // foreign ack, not by the ack handling itself.
  await waitFor(() => server.serverCloses() >= 1, 2000, "server-side close after watchdog");
  const foreignAt = server.lastForeignAckAt();
  const closedAt = server.lastCloseAt();
  assert.ok(foreignAt !== null && closedAt !== null, "missing server-side timestamps");
  assert.ok(
    closedAt - foreignAt >= TEST_GRACE_MS - 150,
    `socket closed too soon after the foreign ack (${closedAt - foreignAt} ms)`,
  );
  server.close();
  console.log("  ✓ C2 foreign stop-ack does not resolve teardown; watchdog rejection stands");
}

// ------------------------------------------------------------------ round 10, C3

async function testWatchdogRejectionIsAuthoritative() {
  // C3: cancel, no ack, grace expires -> teardown REJECTS and the socket is
  // FORCE-closed (the server never closes first). A later close event must
  // not retroactively resolve teardown, and hardCancel after the rejection
  // (called twice) changes nothing.
  const server = await startMockServer({ reply: "partial", stop: "ignore" });
  const controller = new AbortController();
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: controller.signal,
    stopGraceMs: TEST_GRACE_MS,
    callbacks: {
      onText: () => controller.abort(),
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  const settledError = await within(rejectionOf(handle.settled), 5000, "settled");
  assert.equal((settledError as Error).message, "__CANCELLED__");
  const teardownError = await within(rejectionOf(handle.teardown), 5000, "teardown rejection");
  assert.ok(teardownError instanceof CopilotTeardownTimeoutError);
  // The watchdog force-closed the socket: the server (which never closes on
  // its own here) saw the close shortly after the rejection.
  await waitFor(() => server.serverCloses() >= 1, 2000, "server-side close after watchdog");
  // hardCancel after the rejection: idempotent, no throw, no effect.
  assert.equal(typeof handle.hardCancel, "function", "handle.hardCancel missing");
  handle.hardCancel!();
  handle.hardCancel!();
  // The rejection is authoritative: the close event that followed the
  // force-close did not retroactively resolve teardown.
  const stillError = await within(rejectionOf(handle.teardown), 1000, "teardown re-read");
  assert.ok(
    stillError instanceof CopilotTeardownTimeoutError,
    "teardown was retroactively resolved after the watchdog rejection",
  );
  assert.equal((await rejectionOf(handle.settled)) === settledError, true);
  assert.equal(((await rejectionOf(handle.settled)) as Error).message, "__CANCELLED__");
  server.close();
  console.log("  ✓ C3 watchdog rejection authoritative; force-close; hardCancel after is a no-op");
}

async function testHardCancelKillsLiveTurn() {
  // C3: hardCancel on a live turn, called twice (idempotent). The runner
  // settles as cancelled, the socket is actually killed (terminate, not a
  // graceful close the server could ignore), no stop frame is sent, and
  // teardown resolves on the resulting close (it was still pending).
  const server = await startMockServer({ reply: "partial", stop: "ack" });
  let handle: CopilotTurnHandle | undefined;
  let firstText: () => void = () => {};
  const gotText = new Promise<void>((resolve) => {
    firstText = resolve;
  });
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    callbacks: {
      onText: () => firstText(),
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  await within(gotText, 5000, "first text");
  assert.equal(typeof handle.hardCancel, "function", "handle.hardCancel missing");
  handle.hardCancel!();
  handle.hardCancel!(); // double call: no-op, no throw
  const settledError = await within(rejectionOf(handle.settled), 2000, "settled");
  assert.equal((settledError as Error).message, "__CANCELLED__");
  await assert.rejects(within(runner, 2000, "runner promise"), /__CANCELLED__/);
  // The transport actually died server-side, without any stop frame.
  await waitFor(() => server.serverCloses() >= 1, 2000, "server-side close after hardCancel");
  assert.equal(server.stops(), 0, "a stop frame was sent during hardCancel");
  // teardown was still pending, so the close event resolves it.
  await within(handle.teardown, 2000, "teardown after hardCancel");
  server.close();
  console.log("  ✓ C3 hardCancel (double call) kills the live turn; teardown resolves on close");
}

// ------------------------------------------------------------------ round 10, C4

async function testRetryWrapperRejectsOnLingeringAttempt() {
  // C4: attempt 1 fails retryably AFTER its handshake completed (handshake
  // error frame), so its cleanup sends a stop frame on a still-open socket
  // that the server ignores: attempt 1's teardown rejects at its grace
  // expiry while attempt 2 already ran and completed cleanly. The wrapper
  // teardown must REJECT on that first rejection even though attempt 2's
  // teardown resolved and the wrapper settled fulfilled.
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ignore",
    handshakeErrorFirstConnection: true,
  });
  let handle: CopilotTurnHandle | undefined;
  let text = "";
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    retryDelayMs: 10,
    stopGraceMs: TEST_GRACE_MS,
    callbacks: {
      onText: (delta) => {
        text += delta;
      },
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  // Attempt 2 succeeded: the wrapper settled fulfilled with its answer.
  await within(handle.settled, 8000, "wrapper settled");
  await within(runner, 8000, "wrapper runner promise");
  assert.equal(text, "Hola");
  assert.equal(server.connections(), 2, "expected exactly one retry");
  // Attempt 2's socket closed cleanly long before attempt 1's grace expired.
  await waitFor(() => server.serverCloses() >= 1, 2000, "attempt 2 socket close");
  // Attempt 1 lingered past its grace: the wrapper teardown REJECTS.
  const teardownError = await within(rejectionOf(handle.teardown), 8000, "wrapper teardown");
  assert.ok(
    teardownError instanceof CopilotTeardownTimeoutError,
    `expected CopilotTeardownTimeoutError from the lingering attempt, got ${String(teardownError)}`,
  );
  assert.equal(server.stops(), 1, "attempt 1 never sent its stop frame");
  server.close();
  console.log("  ✓ C4 retry: lingering attempt 1 rejects the wrapper teardown after attempt 2 done");
}

async function testRetryWrapperHardCancel() {
  // C4/C3: the wrapper's hardCancel fans out to the attempt, double call is
  // idempotent. The attempt's transport dies without a stop frame, the
  // wrapper settles cancelled (no retry: __CANCELLED__ is not retryable) and
  // the wrapper teardown resolves once the attempt's close arrived.
  const server = await startMockServer({ reply: "partial", stop: "ack" });
  let handle: CopilotTurnHandle | undefined;
  let firstText: () => void = () => {};
  const gotText = new Promise<void>((resolve) => {
    firstText = resolve;
  });
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    retryDelayMs: 10,
    callbacks: {
      onText: () => firstText(),
    },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  await within(gotText, 5000, "first text");
  assert.equal(typeof handle.hardCancel, "function", "wrapper handle.hardCancel missing");
  handle.hardCancel!();
  handle.hardCancel!();
  const settledError = await within(rejectionOf(handle.settled), 2000, "wrapper settled");
  assert.equal((settledError as Error).message, "__CANCELLED__");
  await assert.rejects(within(runner, 2000, "wrapper runner promise"), /__CANCELLED__/);
  assert.equal(server.connections(), 1, "a retry ran despite the hard cancel");
  await waitFor(() => server.serverCloses() >= 1, 2000, "server-side close after hardCancel");
  assert.equal(server.stops(), 0, "a stop frame was sent during hardCancel");
  await within(handle.teardown, 2000, "wrapper teardown after hardCancel");
  server.close();
  console.log("  ✓ C4 wrapper hardCancel (double call) kills the attempt; teardown resolves");
}

const tests: Array<[string, () => Promise<void>]> = [
  ["cancel -> stop-ack -> teardown resolves", testCancelStopAckResolvesTeardown],
  ["cancel -> no ack + open past grace -> teardown rejects", testCancelNoAckRejectsTeardown],
  ["normal completion -> teardown resolves", testNormalCompletionResolvesTeardown],
  ["teardown rejection does not settle the runner", testTeardownRejectionDoesNotTouchRunner],
  ["retry wrapper exposes one handle", testRetryWrapperHandle],
  ["C1 pre-aborted signal settles both promises", testPreAbortedSignalSettlesBothPromises],
  ["C1 upload abort settles both promises", testUploadAbortSettlesBothPromises],
  ["C1 constructor throw settles both promises", testConstructorThrowSettlesBothPromises],
  ["C2 foreign stop-ack does not resolve teardown", testForeignStopAckDoesNotResolveTeardown],
  ["C3 watchdog rejection is authoritative", testWatchdogRejectionIsAuthoritative],
  ["C3 hardCancel kills a live turn (double call)", testHardCancelKillsLiveTurn],
  ["C4 retry wrapper rejects on a lingering attempt", testRetryWrapperRejectsOnLingeringAttempt],
  ["C4 retry wrapper hardCancel (double call)", testRetryWrapperHardCancel],
];

let failures = 0;
for (const [name, test] of tests) {
  try {
    await test();
  } catch (error) {
    failures++;
    console.error(`  ✗ ${name}`);
    console.error(error);
  }
}

if (failures > 0) {
  console.error(`${failures} of ${tests.length} teardown tests failed`);
  process.exit(1);
}
console.log(`teardown tests: ${tests.length} passed`);
