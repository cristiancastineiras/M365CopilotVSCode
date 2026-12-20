/**
 * Teardown-signal tests for the shared contract (external review round 8,
 * PASS B adversarial): the runner settling is NOT proof the upstream
 * operation is dead, so each turn exposes a `teardown` promise through the
 * `onTurnHandle` option (see CopilotTurnHandle in src/bizchat/client.ts).
 * These tests run streamCopilotTurn / streamCopilotTurnWithRetry against a
 * local mock SignalR server that speaks the real handshake + frame protocol:
 *
 *   1. cancel -> stop-ack                      -> teardown RESOLVES (on the ack)
 *   2. cancel -> no ack, socket open past grace -> teardown REJECTS
 *   3. normal completion                       -> teardown RESOLVES (socket close)
 *   4. stopSignal early success, no ack        -> runner RESOLVES, teardown REJECTS later
 *                                                  (a teardown rejection never settles
 *                                                   the runner early or changes it)
 *   5. streamCopilotTurnWithRetry              -> one wrapper handle; teardown resolves
 *                                                  when every attempt's socket is closed
 *
 * Run: node --experimental-strip-types --import ./test/register.mjs test/teardown.test.mts
 */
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
type StopBehavior = "ack" | "ignore";

/**
 * A mock BizChat server. `reply` controls what the chat invocation gets:
 * "partial" streams one text update and keeps generating (no end marker), so
 * a cancel still has a live upstream operation to stop; "end-of-request"
 * finishes the turn normally. `stop` controls the answer to the stop frame:
 * "ack" sends the completion frame that is the server's stop-ack, "ignore"
 * keeps the socket open and says nothing.
 * `failFirstConnection` closes the first socket right after the handshake
 * ack, without any chat content (a retryable failure for the retry test).
 */
function startMockServer(options: {
  reply: Reply;
  stop: StopBehavior;
  failFirstConnection?: boolean;
}): Promise<{ port: number; close: () => void; stops: () => number; connections: () => number }> {
  return new Promise((resolve) => {
    let stops = 0;
    let connections = 0;
    const wss = new WebSocketServer({ port: 0 }, () => {
      const addr = wss.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        close: () => wss.close(),
        stops: () => stops,
        connections: () => connections,
      });
    });

    wss.on("connection", (socket) => {
      connections++;
      const failThisOne = options.failFirstConnection === true && connections === 1;
      let handshaken = false;
      socket.on("message", (data) => {
        for (const chunk of data.toString().split(RS)) {
          if (!chunk) continue;
          const frame = JSON.parse(chunk);

          if (!handshaken) {
            // handshake request {protocol,version}
            handshaken = true;
            socket.send("{}" + RS); // ack
            if (failThisOne) setTimeout(() => socket.close(), 5);
            continue;
          }

          if (frame.target === "Metrics") continue;

          if (frame.target === "stop") {
            stops++;
            if (options.stop === "ack") {
              // The server's completion for the stop invocation is its ack.
              socket.send(JSON.stringify({ type: 3, invocationId: "1" }) + RS);
            }
            continue;
          }

          if (frame.target === "chat" && !failThisOne) {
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

/** The rejection value of a promise, or null when it fulfills. */
function rejectionOf(promise: Promise<void>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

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
  // The stop frame went out and the server acked it: teardown resolves.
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
  // REJECTS. STOP_GRACE_MS is 2000; allow generous headroom.
  const teardownError = await within(rejectionOf(handle.teardown), 10000, "teardown rejection");
  assert.ok(
    teardownError instanceof CopilotTeardownTimeoutError,
    `expected CopilotTeardownTimeoutError, got ${String(teardownError)}`,
  );
  // The runner settled on its own, long before the grace expired, and its
  // outcome is untouched by the teardown rejection.
  assert.ok(
    Date.now() - settledAt >= 1500,
    "teardown rejected before the stop grace could expire",
  );
  assert.ok(!(settledError instanceof CopilotTeardownTimeoutError));
  assert.equal(server.stops(), 1, "server never received the stop frame");
  server.close();
  console.log("  ✓ cancel -> no ack + socket open past grace -> teardown rejects");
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
  const teardownError = await within(rejectionOf(handle.teardown), 10000, "teardown rejection");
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

const tests: Array<[string, () => Promise<void>]> = [
  ["cancel -> stop-ack -> teardown resolves", testCancelStopAckResolvesTeardown],
  ["cancel -> no ack + open past grace -> teardown rejects", testCancelNoAckRejectsTeardown],
  ["normal completion -> teardown resolves", testNormalCompletionResolvesTeardown],
  ["teardown rejection does not settle the runner", testTeardownRejectionDoesNotTouchRunner],
  ["retry wrapper exposes one handle", testRetryWrapperHandle],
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
