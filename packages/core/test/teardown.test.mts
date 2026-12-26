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
 *                                                  no stop frame, teardown REJECTS as
 *                                                  unconfirmed (round 11 changed this:
 *                                                  was "resolves on close")
 *   C4 12. retry: attempt 1 fails after its invocation was sent and its close is
 *                                                  unconfirmed while attempt 2 runs ->
 *                                                  wrapper teardown REJECTS
 *      13. wrapper hardCancel (double call)     -> the attempt's transport dies,
 *                                                  wrapper teardown REJECTS as
 *                                                  unconfirmed (round 11 changed this)
 *
 *   round 11 (workstream C, pinned teardown semantics): a socket close ALONE
 *   never resolves teardown. It resolves only on a correlated stop-ack, on a
 *   normal end-of-turn completion (final completion frame) followed by the
 *   socket close, or when no chat invocation ever left on the transport.
 *   Every other close REJECTS with CopilotUnconfirmedTeardownError.
 *   14. error chat-completion -> fail -> LOCAL close -> teardown REJECTS
 *                                                  (local close without ack)
 *   15. error-bearing stop completion           -> teardown REJECTS as
 *                                                  unconfirmed, not an ack
 *   16. hardCancel during the stop-grace wait   -> socket terminated at once,
 *                                                  teardown REJECTS as
 *                                                  unconfirmed (not the watchdog)
 *   17. hardCancel during the image upload      -> upload aborted, settled
 *                                                  rejects, teardown RESOLVES
 *                                                  (no socket ever opened)
 *   18. wrapper hardCancel during retry backoff -> backoff ends early, NO
 *                                                  retry is dispatched,
 *                                                  wrapper teardown RESOLVES
 *   19. retry wrapper happy path                -> attempt 1 fails before its
 *                                                  invocation (teardown
 *                                                  resolves), attempt 2
 *                                                  completes normally ->
 *                                                  wrapper teardown RESOLVES
 *   5/11/12/13 above were updated to the round-11 expectations where the
 *   pinned semantics changed the outcome.
 *
 *   round 12 (workstream C, ack predicate + retry gating):
 *   C1 20. stop-ack with a FALSY error field (null, "", 0, {}) -> teardown
 *                                                  REJECTS on field presence,
 *                                                  not truthiness
 *   C2 21. completion with NO invocationId after stop -> must not decide
 *                                                  teardown; watchdog stands
 *   C3 22. retry with attempt 1 teardown PENDING past the backoff -> no
 *                                                  dispatch; on rejection the
 *                                                  retry is SKIPPED
 *      23. retry with attempt 1 teardown resolving LATE (delayed ack) ->
 *                                                  attempt 2 dispatched only
 *                                                  after the resolution
 *   C5 24. confirmed ACK then hardCancel -> exactly one teardown decision,
 *                                                  no state change afterwards
 *   5/12 above were updated to the round-12 contract: an attempt whose
 *   teardown rejects now SKIPS the retry (previously the retry ran anyway).
 *
 *   round 13 (workstream C, wire evidence + retry proof + liveness):
 *   C1 25. the mock "ack" now mirrors the REAL captured BizChat stop-ack
 *                                                  shape (round-13 live
 *                                                  capture: no `error` field,
 *                                                  result.result.value
 *                                                  "Success"); a stop
 *                                                  completion with an
 *                                                  explicit non-Success
 *                                                  result value and no error
 *                                                  field REJECTS teardown
 *   C2 26. the onInvocationSent seam fires exactly when the chat invocation
 *                                                  leaves, after handle
 *                                                  delivery, and never on a
 *                                                  pre-invocation failure
 *      27. retry gate fails closed on the old-core shape (invocation sent,
 *                                                  no handle delivered): no
 *                                                  attempt 2, wrapper
 *                                                  teardown REJECTS
 *      28. control: no invocation and no handle -> the no-handle path still
 *                                                  retries after the backoff
 *   C3 29. caller signal abort while the retry gate is pending -> gate wait
 *                                                  ends early, no retry
 *      30. wrapper hardCancel while the retry gate is pending -> gate wait
 *                                                  ends early, no retry,
 *                                                  attempt transport killed,
 *                                                  wrapper teardown REJECTS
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
  buildToolCatalog,
  buildToolProtocolInstructions,
  ToolCallDecoder,
  streamCopilotTurn,
  streamCopilotTurnWithRetry,
  CopilotClientError,
  CopilotLicenseError,
  isAccountLevelError,
  serviceResultError,
  CopilotTeardownTimeoutError,
  CopilotUnconfirmedTeardownError,
  type CopilotTurnHandle,
  noteThrottled, noteServed, accountThrottledUntil, THROTTLE_HOLD_MS,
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
type StopBehavior = "ack" | "ignore" | "foreign-ack" | "error-ack" | "noid-ack" | "badvalue-ack";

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
  /** When each connection opened (epoch ms), in order. */
  connectionTimes: () => number[];
  /** When the stop ack was sent (epoch ms), null if none. */
  stopAckAt: () => number | null;
}

/**
 * A mock BizChat server (HTTP + WebSocket upgrade on one port, so the image
 * UploadFile endpoint can be hung for the upload-abort test). `reply` controls
 * what the chat invocation gets: "partial" streams one text update and keeps
 * generating (no end marker), so a cancel still has a live upstream operation
 * to stop; "end-of-request" finishes the turn normally. `stop` controls the
 * answer to the stop frame: "ack" echoes a completion with the stop frame's
 * own invocationId shaped like the REAL captured BizChat stop-ack (round-13
 * C1 live capture: no `error` field, `result.result.value` "Success" with the
 * "Stop requested. StopReason: ClientRequested" message), "ignore" keeps the
 * socket open and says nothing, "foreign-ack" sends a completion for the CHAT
 * invocation (id "0") instead, a stale/foreign ack that must not confirm
 * teardown, "error-ack" sends a completion for the stop invocation
 * carrying an `error` FIELD (the value configurable through `stopErrorValue`,
 * so falsy values like null, "", 0 and {} can be tested: field presence, not
 * truthiness, must reject teardown), "noid-ack" sends a completion with
 * NO invocationId at all, which must not be mistaken for the stop-ack
 * either, and "badvalue-ack" sends a completion for the stop invocation
 * with NO error field but an explicit non-"Success" result value, which
 * must reject teardown as unconfirmed (round-13 C1: the captured success
 * value is exactly "Success"). `stopAckDelayMs` delays the "ack" answer, so a
 * test can hold an attempt's teardown pending past the retry backoff. `failFirstConnection`
 * closes the first socket right after the handshake ack, without any chat
 * content (a retryable failure whose close is unconfirmed under round 11: the
 * invocation was sent). `handshakeErrorFirstConnection` answers the first
 * handshake with an error frame: the client fails retryably BEFORE its
 * invocation was sent, so its teardown resolves (nothing upstream exists).
 * `transientErrorFirstConnection` answers the first chat invocation with an
 * error completion whose reason looks transient: the client fails retryably
 * AFTER the invocation was sent and closes locally, an unconfirmed close that
 * must reject teardown. `transientResultFirstConnection` answers the first
 * chat invocation with a result frame whose value looks transient (no end
 * marker, so the turn is still live server-side): the client fails retryably,
 * sends the stop frame, and its teardown stays PENDING until the stop is
 * acked or the grace expires - the round-12 C3 retry-gating scenario.
 * `errorCompletion` answers every chat invocation with
 * an error completion after the partial text (the local-close-without-ack
 * scenario). `hangUploads` never answers the image UploadFile POST.
 */
function startMockServer(options: {
  reply: Reply;
  stop: StopBehavior;
  snapshotFrames?: unknown[];
  wireFrames?: (invocationId: string) => object[];
  failFirstConnection?: boolean;
  handshakeErrorFirstConnection?: boolean;
  transientErrorFirstConnection?: boolean;
  transientResultFirstConnection?: boolean;
  errorCompletion?: boolean;
  internalErrorEnd?: "matching" | "foreign" | "missing" | "error";
  licenseErrorCode?: string;
  disengagedEnd?: "matching" | "foreign" | "missing" | "error" | "result" | "noid" | "foreign-marker";
  hangUploads?: boolean;
  stopErrorValue?: unknown;
  stopAckDelayMs?: number;
  onUploadStart?: () => void;
  /** Called when a chat invocation frame arrives (round-13 C2 ordering test). */
  onChatInvocation?: () => void;
}): Promise<MockServer> {
  return new Promise((resolve) => {
    let stops = 0;
    let connections = 0;
    let serverCloses = 0;
    let lastCloseAt: number | null = null;
    let foreignAcks = 0;
    let lastForeignAckAt: number | null = null;
    const connectionTimes: number[] = [];
    let stopAckAt: number | null = null;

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
      connectionTimes.push(Date.now());
      const index = connections;
      const failThisOne = options.failFirstConnection === true && index === 1;
      const handshakeErrorThisOne = options.handshakeErrorFirstConnection === true && index === 1;
      const transientErrorThisOne = options.transientErrorFirstConnection === true && index === 1;
      const transientResultThisOne =
        options.transientResultFirstConnection === true && index === 1;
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
              // it echoes the invocationId the stop frame carried. Shaped
              // like the REAL captured BizChat stop-ack (round-13 C1 live
              // capture, both cancel paths): no `error` field, and
              // result.result.value "Success" with the stop message.
              // Optional delay, so a test can hold the client's teardown
              // pending.
              const sendAck = () => {
                stopAckAt = Date.now();
                socket.send(
                  JSON.stringify({
                    type: 3,
                    invocationId: frame.invocationId,
                    result: {
                      conversationId: "00000000-0000-0000-0000-000000000000",
                      result: {
                        value: "Success",
                        message: "Stop requested. StopReason: ClientRequested",
                        serviceVersion: "1.0.03640.75410",
                      },
                    },
                  }) + RS,
                );
              };
              if (options.stopAckDelayMs) setTimeout(sendAck, options.stopAckDelayMs);
              else sendAck();
            } else if (options.stop === "error-ack") {
              // A completion for the stop invocation carrying an `error`
              // FIELD: the stop was refused, so teardown must reject as
              // unconfirmed. The value is configurable so falsy values
              // (null, "", 0, {}) can be tested - presence, not truthiness,
              // must decide.
              socket.send(
                JSON.stringify({
                  type: 3,
                  invocationId: frame.invocationId,
                  error:
                    options.stopErrorValue !== undefined
                      ? options.stopErrorValue
                      : "mock stop refusal",
                }) + RS,
              );
            } else if (options.stop === "foreign-ack") {
              // A completion for the CHAT invocation (id "0"), not for the
              // stop invocation: stale/foreign, must not confirm teardown.
              foreignAcks++;
              lastForeignAckAt = Date.now();
              socket.send(JSON.stringify({ type: 3, invocationId: "0" }) + RS);
            } else if (options.stop === "noid-ack") {
              // A completion with NO invocationId: must not be mistaken for
              // the stop-ack either.
              socket.send(JSON.stringify({ type: 3 }) + RS);
            } else if (options.stop === "badvalue-ack") {
              // Round-13 C1: a completion for the stop invocation with NO
              // error field but an explicit non-"Success" result value.
              // The captured success ack reports value "Success", so an
              // explicit different value is affirmative evidence the stop
              // did not succeed: teardown must REJECT as unconfirmed.
              socket.send(
                JSON.stringify({
                  type: 3,
                  invocationId: frame.invocationId,
                  result: { result: { value: "Failed", message: "mock stop failure" } },
                }) + RS,
              );
            }
            continue;
          }

          if (frame.target === "chat") options.onChatInvocation?.();

          if (
            frame.target === "chat" &&
            !failThisOne &&
            !handshakeErrorThisOne &&
            !transientErrorThisOne &&
            !transientResultThisOne
          ) {
            setTimeout(() => {
              // The actual M365 wire trace: correlated StreamItem containing
              // bot Disengaged, followed by an empty completion for that chat.
              if (options.disengagedEnd) {
                socket.send(JSON.stringify({
                  type: 2,
                  invocationId: options.disengagedEnd === "foreign-marker" ? "999" : frame.invocationId,
                  item: { messages: [{ author: "bot", messageType: "Disengaged" }] },
                }) + RS);
                if (options.disengagedEnd === "missing") socket.close();
                else setTimeout(() => socket.send(JSON.stringify({
                  type: 3,
                  ...(options.disengagedEnd === "noid" ? {} : {
                    invocationId: options.disengagedEnd === "foreign" ? "999" : frame.invocationId,
                  }),
                  ...(options.disengagedEnd === "error" ? { error: null } : {}),
                  ...(options.disengagedEnd === "result" ? { result: {} } : {}),
                }) + RS), 15);
                return;
              }
              if (options.internalErrorEnd) {
                socket.send(JSON.stringify({
                  type: 2, invocationId: frame.invocationId,
                  item: { result: options.licenseErrorCode
                    ? { value: "ForbiddenRequest", errorCode: options.licenseErrorCode }
                    : { value: "InternalError", message: "try again" } },
                }) + RS);
                if (options.internalErrorEnd === "missing") socket.close();
                else setTimeout(() => socket.send(JSON.stringify({
                  type: 3,
                  invocationId: options.internalErrorEnd === "foreign" ? "999" : frame.invocationId,
                  ...(options.internalErrorEnd === "error" ? { error: "failed" } : {}),
                }) + RS), 15);
                return;
              }
              if (options.wireFrames) {
                for (const response of options.wireFrames(frame.invocationId)) {
                  socket.send(JSON.stringify(response) + RS);
                }
                return;
              }
              if (options.snapshotFrames) {
                for (const payload of options.snapshotFrames) {
                  socket.send(JSON.stringify({type:1,target:"update",arguments:[payload]})+RS);
                }
              } else socket.send(botUpdate([{ author: "bot", text: "Hola" }]));
              if (options.errorCompletion) {
                // The chat invocation completes WITH an error after the
                // partial text: the client fails and closes locally, an
                // unconfirmed close that must reject teardown.
                socket.send(
                  JSON.stringify({
                    type: 3,
                    invocationId: frame.invocationId,
                    error: "mock turn failure",
                  }) + RS,
                );
              } else if (options.reply === "end-of-request") {
                socket.send(botUpdate([{ author: "bot", messageType: "EndOfRequest" }]));
                socket.send(JSON.stringify({ type: 3, invocationId: frame.invocationId }) + RS);
              }
            }, 5);
          }

          if (frame.target === "chat" && transientErrorThisOne) {
            // A retryable failure AFTER the invocation was sent: an error
            // completion whose reason looks transient (capacity), so the
            // wrapper retries, but the client's local close afterwards is
            // unconfirmed and must reject teardown.
            setTimeout(() => {
              socket.send(
                JSON.stringify({
                  type: 3,
                  invocationId: frame.invocationId,
                  error: "capacity exceeded, try again",
                }) + RS,
              );
            }, 5);
          }

          if (frame.target === "chat" && transientResultThisOne) {
            // Round-12 C3 scenario: a retryable failure that leaves the turn
            // LIVE server-side (a result frame with a transient-looking
            // value, no end marker). The client fails retryably, sends the
            // stop frame, and its teardown stays PENDING until the stop is
            // acked or the grace expires.
            setTimeout(() => {
              socket.send(
                JSON.stringify({
                  type: 1,
                  target: "update",
                  arguments: [{ result: { value: "capacity exceeded, try again" } }],
                }) + RS,
              );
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
        connectionTimes: () => connectionTimes,
        stopAckAt: () => stopAckAt,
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
  // Round 12 rewrote this test (C3 retry gating): attempt 1 fails with a
  // bare socket close AFTER its chat invocation was sent (failFirstConnection).
  // That close is unconfirmed (no stop-ack, no final completion frame), so
  // attempt 1's teardown REJECTS with CopilotUnconfirmedTeardownError. Under
  // the round-12 contract the wrapper must NOT dispatch attempt 2 into an
  // unconfirmed transport: the retry is SKIPPED and the wrapper fails with
  // attempt 1's own error. The wrapper exposes ONE handle for the whole
  // retry; its teardown REJECTS with attempt 1's rejection.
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
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  // Attempt 1 failed and the retry was skipped: the wrapper settled REJECTS
  // with attempt 1's own error, and no second connection was ever made.
  const settledError = await within(rejectionOf(handle.settled), 8000, "wrapper settled");
  assert.ok(settledError instanceof CopilotClientError);
  assert.notEqual((settledError as Error).message, "__CANCELLED__");
  await assert.rejects(within(runner, 8000, "wrapper runner promise"));
  assert.equal(text, "", "attempt 2 ran and emitted text despite the unconfirmed teardown");
  assert.equal(server.connections(), 1, "a retry was dispatched despite the unconfirmed teardown");
  // Attempt 1's bare close is unconfirmed: the wrapper teardown REJECTS.
  const teardownError = await within(rejectionOf(handle.teardown), 8000, "wrapper teardown");
  assert.ok(
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError from attempt 1's bare close, got ${String(teardownError)}`,
  );
  server.close();
  console.log("  ✓ R12 retry wrapper: unconfirmed attempt 1 SKIPS the retry; teardown REJECTS");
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
  // Round 11 (decisive): hardCancel on a live turn, called twice (idempotent).
  // The runner settles as cancelled, the socket is actually killed (terminate,
  // not a graceful close the server could ignore), no stop frame is sent. The
  // LOCAL close that follows does NOT prove the upstream operation stopped,
  // so teardown REJECTS as unconfirmed (CopilotUnconfirmedTeardownError); it
  // must not resolve, and the rejection is authoritative.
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
  // Round 11: the local close after hardCancel REJECTS teardown as
  // unconfirmed; it must not resolve it.
  const teardownError = await within(rejectionOf(handle.teardown), 2000, "teardown after hardCancel");
  assert.ok(
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError after hardCancel, got ${String(teardownError)}`,
  );
  // The rejection is authoritative: a later re-read still rejects.
  const stillError = await within(rejectionOf(handle.teardown), 1000, "teardown re-read");
  assert.ok(stillError instanceof CopilotUnconfirmedTeardownError);
  server.close();
  console.log("  ✓ C3/R11 hardCancel (double call) kills the live turn; close REJECTS teardown");
}

// ------------------------------------------------------------------ round 10, C4

async function testRetryWrapperRejectsOnLingeringAttempt() {
  // Round 12 rewrote this test (C3 retry gating): attempt 1 gets an error
  // completion with a transient-looking reason (retryable), fails, and closes
  // locally; that local close rejects its teardown as unconfirmed. Under the
  // round-12 contract the wrapper must NOT dispatch attempt 2 while attempt
  // 1's teardown is unconfirmed: the retry is SKIPPED, the wrapper settled
  // REJECTS with attempt 1's own error, and the wrapper teardown REJECTS
  // with the unconfirmed-close rejection.
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ack",
    transientErrorFirstConnection: true,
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
  // The retry was skipped: the wrapper settled REJECTS with attempt 1's
  // error and no second connection was made.
  const settledError = await within(rejectionOf(handle.settled), 8000, "wrapper settled");
  assert.ok(settledError instanceof CopilotClientError);
  assert.match((settledError as Error).message, /capacity exceeded/);
  assert.equal(text, "", "attempt 2 ran and emitted text despite the unconfirmed teardown");
  assert.equal(server.connections(), 1, "a retry was dispatched despite the unconfirmed teardown");
  // Attempt 1's post-invocation local close is unconfirmed: the wrapper
  // teardown REJECTS with it.
  const teardownError = await within(rejectionOf(handle.teardown), 8000, "wrapper teardown");
  assert.ok(
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError from the unconfirmed attempt, got ${String(teardownError)}`,
  );
  server.close();
  console.log("  ✓ R12 retry: unconfirmed attempt 1 SKIPS the retry; wrapper teardown REJECTS");
}

async function testRetryWrapperHardCancel() {
  // C4/C3, round 11: the wrapper's hardCancel fans out to the attempt,
  // double call is idempotent. The attempt's transport dies without a stop
  // frame, the wrapper settles cancelled (no retry: __CANCELLED__ is not
  // retryable). Round 11: the attempt's local close after the hardCancel is
  // unconfirmed, so the attempt teardown REJECTS and the wrapper teardown
  // REJECTS with it (first rejection wins); it must not resolve.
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
  // Round 11: the wrapper teardown REJECTS as unconfirmed, not resolves.
  const teardownError = await within(rejectionOf(handle.teardown), 2000, "wrapper teardown");
  assert.ok(
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError after wrapper hardCancel, got ${String(teardownError)}`,
  );
  server.close();
  console.log("  ✓ C4/R11 wrapper hardCancel (double call) kills the attempt; teardown REJECTS");
}

// ------------------------------------------------------------------ round 11

async function testErrorCompletionLocalCloseRejectsTeardown() {
  // Round 11 C1: the server completes the chat invocation WITH an error
  // after partial text. The client fails and closes the socket LOCALLY
  // (the server had ended the turn, so no stop frame). That local close is
  // neither a correlated stop-ack nor a normal completion followed by
  // close, so teardown REJECTS as unconfirmed.
  const server = await startMockServer({ reply: "partial", stop: "ack", errorCompletion: true });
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
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  const settledError = await within(rejectionOf(handle.settled), 5000, "settled");
  assert.match((settledError as Error).message, /mock turn failure/);
  assert.equal(text, "Hola");
  assert.equal(server.stops(), 0, "a stop frame was sent after an error completion");
  await waitFor(() => server.serverCloses() >= 1, 2000, "server-side close");
  const teardownError = await within(rejectionOf(handle.teardown), 2000, "teardown");
  assert.ok(
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError for the local close, got ${String(teardownError)}`,
  );
  server.close();
  console.log("  ✓ R11 error chat-completion -> local close without ack -> teardown REJECTS");
}

async function testErrorStopCompletionRejectsTeardown() {
  // Round 11 C2: cancel -> stop frame -> the server answers with an
  // ERROR-bearing completion for the stop invocation. That is not an ack:
  // the stop was refused, the upstream operation may still be running, so
  // teardown REJECTS as unconfirmed - on the error frame itself, not at the
  // grace expiry and not as a timeout.
  const server = await startMockServer({ reply: "partial", stop: "error-ack" });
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
  assert.ok(
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError for the error stop-completion, got ${String(teardownError)}`,
  );
  assert.ok(!(teardownError instanceof CopilotTeardownTimeoutError));
  assert.equal(server.stops(), 1, "server never received the stop frame");
  // Authoritative: the close that follows does not resolve it.
  const stillError = await within(rejectionOf(handle.teardown), 1000, "teardown re-read");
  assert.ok(stillError instanceof CopilotUnconfirmedTeardownError);
  server.close();
  console.log("  ✓ R11 error-bearing stop completion -> teardown REJECTS as unconfirmed");
}

async function testHardCancelDuringStopGraceRejects() {
  // Round 11 C3: cancel -> stop frame sent, the server ignores it, the turn
  // is inside the stop-grace wait (closing phase). A hardCancel there must
  // terminate the socket IMMEDIATELY (not wait out the grace), and the
  // resulting local close REJECTS teardown as unconfirmed - with
  // CopilotUnconfirmedTeardownError, not the watchdog's timeout.
  const server = await startMockServer({ reply: "partial", stop: "ignore" });
  const controller = new AbortController();
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: controller.signal,
    stopGraceMs: 2000, // long grace: proves the watchdog did not decide it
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
  await waitFor(() => server.stops() >= 1, 2000, "stop frame received");
  const hardCancelAt = Date.now();
  handle.hardCancel!();
  const teardownError = await within(rejectionOf(handle.teardown), 2000, "teardown rejection");
  assert.ok(
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError, got ${String(teardownError)}`,
  );
  assert.ok(!(teardownError instanceof CopilotTeardownTimeoutError));
  // The socket was terminated at once, far inside the 2 s grace.
  assert.ok(
    Date.now() - hardCancelAt < 1500,
    "hardCancel did not terminate the socket immediately during the stop grace",
  );
  await waitFor(() => server.serverCloses() >= 1, 2000, "server-side close after hardCancel");
  server.close();
  console.log("  ✓ R11 hardCancel during stop-grace wait -> immediate terminate, teardown REJECTS");
}

async function testHardCancelDuringUpload() {
  // Round 11 C3: hardCancel while an image upload is in flight. The upload
  // fetch is aborted through the phase signal and the pre-socket exit
  // fires: settled rejects as cancelled, teardown RESOLVES (no socket ever
  // existed), and no connection reaches the server. The hung upload never
  // answers, so only the hardCancel can end this test.
  let handle: CopilotTurnHandle | undefined;
  const server = await startMockServer({
    reply: "partial",
    stop: "ack",
    hangUploads: true,
    onUploadStart: () => handle?.hardCancel?.(),
  });
  const runner = streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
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
  await within(handle.teardown, 2000, "teardown (hardCancel during upload)");
  assert.equal(server.connections(), 0, "a socket was opened despite the hardCancel");
  assert.equal(server.stops(), 0, "a stop frame was sent without a socket");
  server.close();
  console.log("  ✓ R11 hardCancel during upload -> upload aborted, teardown resolves, no socket");
}

async function testWrapperHardCancelDuringBackoffBlocksRetry() {
  // Round 11 C3: attempt 1 fails retryably BEFORE its invocation was sent
  // (handshake error frame), so its teardown resolves (nothing upstream
  // exists). The wrapper enters the retry backoff; a wrapper hardCancel
  // there ends the backoff early and NO retry is dispatched.
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ack",
    handshakeErrorFirstConnection: true,
  });
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    retryDelayMs: 3000, // long backoff: proves the hardCancel ended it early
    callbacks: { onText: () => {} },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  // Attempt 1 failed and sent its stop frame; the wrapper is in the backoff.
  await waitFor(() => server.stops() >= 1, 5000, "attempt 1 stop frame");
  const hardCancelAt = Date.now();
  handle.hardCancel!();
  handle.hardCancel!(); // idempotent
  const settledError = await within(rejectionOf(handle.settled), 2000, "wrapper settled");
  assert.equal((settledError as Error).message, "__CANCELLED__");
  // The backoff was 3000 ms; the cancellation arrived far earlier.
  assert.ok(
    Date.now() - hardCancelAt < 2000,
    "the wrapper hardCancel did not end the retry backoff early",
  );
  assert.equal(server.connections(), 1, "a retry was dispatched despite the wrapper hardCancel");
  // Attempt 1's teardown resolved (no invocation was ever sent), so the
  // wrapper teardown RESOLVES.
  await within(handle.teardown, 2000, "wrapper teardown");
  server.close();
  console.log("  ✓ R11 wrapper hardCancel during backoff -> no retry dispatched; teardown resolves");
}

async function testRetryWrapperTeardownResolvesWhenAttemptsConfirm() {
  // Round 11 wrapper happy path: attempt 1 fails retryably BEFORE its
  // invocation was sent (handshake error frame), so its teardown resolves
  // (nothing upstream exists); attempt 2 completes normally (final
  // completion frame followed by the socket close), so its teardown
  // resolves. The wrapper teardown RESOLVES once every attempt's teardown
  // resolved.
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ack",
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
  await within(handle.settled, 8000, "wrapper settled");
  await within(runner, 8000, "wrapper runner promise");
  assert.equal(text, "Hola");
  assert.equal(server.connections(), 2, "expected exactly one retry");
  await within(handle.teardown, 8000, "wrapper teardown");
  server.close();
  console.log("  ✓ R11 retry wrapper happy path -> every attempt confirmed, teardown RESOLVES");
}

// ------------------------------------------------------------------ round 12

async function testStopAckRejectsOnFalsyErrorFieldPresence() {
  // Round-12 C1: the stop-ack predicate must reject on error FIELD PRESENCE,
  // not truthiness. A type-3 completion carrying the stop invocation id with
  // ANY error field - even a falsy one - rejects teardown as unconfirmed
  // (CopilotUnconfirmedTeardownError), on the frame itself, not at the grace
  // expiry and not as a resolution.
  for (const value of [null, "", 0, {}]) {
    const server = await startMockServer({
      reply: "partial",
      stop: "error-ack",
      stopErrorValue: value,
    });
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
      teardownError instanceof CopilotUnconfirmedTeardownError,
      `error field ${JSON.stringify(value)}: expected CopilotUnconfirmedTeardownError, got ${String(teardownError)}`,
    );
    assert.ok(!(teardownError instanceof CopilotTeardownTimeoutError));
    // The rejection came on the error frame itself, well inside the grace.
    assert.ok(
      Date.now() - cancelledAt < TEST_GRACE_MS - 100,
      `error field ${JSON.stringify(value)}: teardown rejected at the grace expiry, not on the frame`,
    );
    assert.equal(server.stops(), 1, "server never received the stop frame");
    // Authoritative: the close that follows does not resolve it.
    const stillError = await within(rejectionOf(handle.teardown), 1000, "teardown re-read");
    assert.ok(stillError instanceof CopilotUnconfirmedTeardownError);
    server.close();
  }
  console.log("  ✓ R12 C1 stop-ack rejects on error field presence (null, \"\", 0, {})");
}

async function testNoIdCompletionAfterStopDoesNotResolveTeardown() {
  // Round-12 C2: after the stop frame, the server sends a completion with NO
  // invocationId. It must not be mistaken for the stop-ack (and must not
  // reject either): teardown stays pending and the watchdog rejection at the
  // grace expiry stands.
  const server = await startMockServer({ reply: "partial", stop: "noid-ack" });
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
    `expected CopilotTeardownTimeoutError (no-id completion must not decide teardown), got ${String(teardownError)}`,
  );
  assert.ok(
    Date.now() - cancelledAt >= TEST_GRACE_MS - 100,
    "teardown settled before the stop grace could expire (no-id completion decided it?)",
  );
  assert.equal(server.stops(), 1, "server never received the stop frame");
  server.close();
  console.log("  ✓ R12 C2 completion without invocationId does not decide teardown");
}

async function testRetryWaitsForPendingTeardownThenSkipsOnRejection() {
  // Round-12 C3, the pending case: attempt 1 fails retryably while its turn
  // is still live server-side (transient result frame, no end marker), so it
  // sends the stop frame and its teardown stays PENDING (the server ignores
  // the stop). The backoff (50 ms) elapses long before the grace (400 ms):
  // the wrapper must NOT dispatch attempt 2 while the teardown is pending.
  // When the grace expires the teardown REJECTS (timeout), and the retry is
  // SKIPPED: the wrapper fails with attempt 1's own error.
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ignore",
    transientResultFirstConnection: true,
  });
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    retryDelayMs: 50,
    stopGraceMs: TEST_GRACE_MS,
    callbacks: { onText: () => {} },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  await waitFor(() => server.stops() >= 1, 5000, "attempt 1 stop frame");
  const stopAt = Date.now();
  // Past the backoff (50 ms), well inside the grace (400 ms): no attempt 2.
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(
    server.connections(),
    1,
    "attempt 2 was dispatched while attempt 1's teardown was still pending",
  );
  // The grace expires: attempt 1's teardown REJECTS (timeout) and the retry
  // is skipped.
  const settledError = await within(rejectionOf(handle.settled), 8000, "wrapper settled");
  assert.ok(settledError instanceof CopilotClientError);
  assert.match((settledError as Error).message, /capacity exceeded/);
  assert.equal(server.connections(), 1, "a retry was dispatched after the teardown rejection");
  assert.equal(server.stops(), 1);
  const teardownError = await within(rejectionOf(handle.teardown), 8000, "wrapper teardown");
  assert.ok(
    teardownError instanceof CopilotTeardownTimeoutError,
    `expected CopilotTeardownTimeoutError from attempt 1's grace expiry, got ${String(teardownError)}`,
  );
  assert.ok(Date.now() - stopAt >= TEST_GRACE_MS - 100, "the grace expired too early");
  server.close();
  console.log("  ✓ R12 C3 retry waits while teardown pending, SKIPS on rejection");
}

async function testRetryWaitsForTeardownResolutionBeforeDispatch() {
  // Round-12 C3, the resolved case: attempt 1 fails retryably with its turn
  // still live server-side, sends the stop frame, and the server ACKS the
  // stop only after 250 ms - long past the 50 ms backoff. The wrapper must
  // WAIT for the teardown resolution and dispatch attempt 2 only after the
  // ack, not at the backoff boundary. Attempt 2 then completes normally.
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ack",
    stopAckDelayMs: 250,
    transientResultFirstConnection: true,
  });
  let handle: CopilotTurnHandle | undefined;
  let text = "";
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    retryDelayMs: 50,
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
  await within(handle.settled, 8000, "wrapper settled");
  await within(runner, 8000, "wrapper runner promise");
  assert.equal(text, "Hola");
  assert.equal(server.connections(), 2, "expected exactly one retry");
  assert.equal(server.stops(), 1);
  // Attempt 2 was dispatched only after the stop ack resolved attempt 1's
  // teardown, not at the 50 ms backoff boundary.
  const times = server.connectionTimes();
  const ackAt = server.stopAckAt();
  assert.ok(ackAt !== null, "server never sent the stop ack");
  assert.equal(times.length, 2);
  assert.ok(
    times[1] >= ackAt - 20,
    `attempt 2 connected before the stop ack (${times[1]} < ${ackAt})`,
  );
  assert.ok(
    times[1] - times[0] >= 150,
    `attempt 2 connected too early (${times[1] - times[0]} ms after attempt 1; the 250 ms ack wait was not honored)`,
  );
  // Every attempt's teardown resolved: the wrapper teardown RESOLVES.
  await within(handle.teardown, 8000, "wrapper teardown");
  server.close();
  console.log("  ✓ R12 C3 retry waits for teardown resolution before dispatching attempt 2");
}

async function testConfirmedAckThenHardCancelDecidesOnce() {
  // Round-12 C5, the once-guard: cancel -> stop frame -> the server ACKS
  // (teardown RESOLVES on the correlated ack). A hardCancel afterwards
  // (called twice) must not change any state: exactly one teardown decision
  // was made, the resolution stands, the runner's cancellation stands, and
  // no further stop frame or connection appears.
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
  // The correlated ack resolved teardown.
  await within(handle.teardown, 5000, "teardown after stop-ack");
  assert.equal(server.stops(), 1, "server never received the stop frame");
  // hardCancel after the confirmed ack, twice: no state change afterwards.
  assert.equal(typeof handle.hardCancel, "function", "handle.hardCancel missing");
  handle.hardCancel!();
  handle.hardCancel!();
  await waitFor(() => server.serverCloses() >= 1, 2000, "server-side close after ack");
  await new Promise((r) => setTimeout(r, 100));
  // The single teardown decision (the ack resolution) still stands.
  assert.equal(
    await rejectionOf(handle.teardown),
    null,
    "teardown changed state after the confirmed ack and hardCancel",
  );
  // The runner's outcome is untouched.
  const stillSettled = await rejectionOf(handle.settled);
  assert.equal(stillSettled, settledError, "settled changed after hardCancel");
  assert.equal((stillSettled as Error).message, "__CANCELLED__");
  // No further upstream activity.
  assert.equal(server.stops(), 1, "a second stop frame was sent after the ack");
  assert.equal(server.connections(), 1, "a new connection was opened after the ack");
  server.close();
  console.log("  ✓ R12 C5 confirmed ack then hardCancel: one teardown decision, no state change");
}

// ------------------------------------------------------------------ round 13

async function testStopAckRejectsOnNonSuccessResultValue() {
  // Round-13 C1: wire evidence (two live captures, one per cancel path)
  // shows the real success stop-ack carries NO error field and
  // result.result.value "Success". A correlated stop completion with no
  // error field but an explicit non-Success result value is affirmative
  // evidence the stop did not succeed: teardown must REJECT as unconfirmed
  // on the frame itself, not resolve as an ack.
  const server = await startMockServer({ reply: "partial", stop: "badvalue-ack" });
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
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError, got ${String(teardownError)}`,
  );
  assert.ok(!(teardownError instanceof CopilotTeardownTimeoutError));
  // The rejection came on the frame itself, well inside the grace.
  assert.ok(
    Date.now() - cancelledAt < TEST_GRACE_MS - 100,
    "teardown rejected at the grace expiry, not on the frame",
  );
  assert.match((teardownError as Error).message, /Failed/);
  assert.equal(server.stops(), 1, "server never received the stop frame");
  server.close();
  console.log("  ✓ R13 C1 stop completion with non-Success result value rejects teardown");
}

async function testInvocationSentSeamFiresExactlyAtInvocation() {
  // Round-13 C2: the onInvocationSent seam must fire exactly when the chat
  // invocation leaves the transport - after handle delivery (onTurnHandle
  // fires synchronously before any transport work) and before the server
  // receives the frame - and never on a pre-invocation failure. This is the
  // invariant the no-handle retry path relies on: an invocation sent
  // implies a handle was already delivered.
  const events: string[] = [];
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ack",
    onChatInvocation: () => events.push("server-receipt"),
  });
  await streamCopilotTurn({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    callbacks: { onText: () => {} },
    onTurnHandle: () => events.push("handle"),
    onInvocationSent: () => events.push("invocationSent"),
  });
  assert.deepEqual(events, ["handle", "invocationSent", "server-receipt"]);
  server.close();

  // A pre-invocation failure (handshake refused): the seam must NOT fire.
  const server2 = await startMockServer({
    reply: "end-of-request",
    stop: "ack",
    handshakeErrorFirstConnection: true,
  });
  let seamFired = false;
  await assert.rejects(
    within(
      streamCopilotTurn({
        profile: makeProfile(server2.port),
        endpointBase: mockBase(server2.port),
        prompt: "PROMPT",
        tone: null,
        signal: new AbortController().signal,
        callbacks: { onText: () => {} },
        onInvocationSent: () => {
          seamFired = true;
        },
      }),
      5000,
      "handshake-refused turn",
    ),
  );
  assert.equal(seamFired, false, "the seam fired although no invocation was sent");
  server2.close();
  console.log("  ✓ R13 C2 onInvocationSent fires exactly at invocation, after handle delivery");
}

async function testRetryGateFailsClosedWhenInvocationSentWithoutHandle() {
  // Round-13 C2, the old-core shape the round-12 review flagged: an attempt
  // that SENT an invocation but delivered NO handle (simulated through the
  // attemptRunner test seam). The wrapper must not dispatch attempt 2, must
  // fail with attempt 1's own error, and its teardown must REJECT as
  // unconfirmed (a consumer releases a quarantined conversation key only on
  // a teardown resolution, and here the upstream operation's death is
  // unconfirmed).
  let calls = 0;
  const fakeRunner: typeof streamCopilotTurn = async (opts) => {
    calls++;
    opts.onInvocationSent?.(); // an invocation left on the transport
    // no onTurnHandle call: the handle was lost (the old-core shape)
    throw new CopilotClientError("transient mock failure");
  };
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(1),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    retryDelayMs: 10,
    attemptRunner: fakeRunner,
    callbacks: { onText: () => {} },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  const settledError = await within(rejectionOf(handle.settled), 5000, "wrapper settled");
  assert.match((settledError as Error).message, /transient mock failure/);
  assert.equal(
    calls,
    1,
    "a second attempt was dispatched after an invocation was sent without a handle",
  );
  const teardownError = await within(rejectionOf(handle.teardown), 5000, "wrapper teardown");
  assert.ok(
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError, got ${String(teardownError)}`,
  );
  console.log("  ✓ R13 C2 retry gate fails closed: invocation sent, no handle -> no attempt 2");
}

async function testRetryGateStillRetriesWhenNothingWasSent() {
  // Round-13 C2 control: an attempt that failed BEFORE any transport work
  // (no invocation, no handle) still retries after the backoff - the
  // fail-closed guard must not disable legitimate pre-transport retries.
  let calls = 0;
  const fakeRunner: typeof streamCopilotTurn = async () => {
    calls++;
    if (calls === 1) throw new CopilotClientError("transient mock failure");
    // attempt 2 succeeds (and delivers no handle either)
  };
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(1),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    retryDelayMs: 10,
    attemptRunner: fakeRunner,
    callbacks: { onText: () => {} },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  assert.ok(handle, "onTurnHandle did not fire");
  await within(runner, 5000, "wrapper runner");
  await within(handle.settled, 5000, "wrapper settled");
  assert.equal(calls, 2, "the no-handle pre-transport retry did not run");
  // Nothing upstream ever existed, so the wrapper teardown RESOLVES.
  await within(handle.teardown, 5000, "wrapper teardown");
  console.log("  ✓ R13 C2 control: no invocation and no handle -> retry still runs");
}

async function testCallerAbortDuringPendingRetryGateBlocksRetry() {
  // Round-13 C3: attempt 1 fails retryably with its turn still live
  // server-side (transient result frame, stop ignored), so its teardown
  // stays PENDING past the 50 ms backoff - the wrapper is inside the retry
  // gate, waiting on the teardown outcome. The CALLER'S signal aborts
  // there: the gate wait must end early, NO retry is dispatched, and the
  // wrapper fails with attempt 1's own error.
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ignore",
    transientResultFirstConnection: true,
  });
  const caller = new AbortController();
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: caller.signal,
    retryDelayMs: 50,
    stopGraceMs: 2000, // long grace: without the abort the gate would wait on it
    callbacks: { onText: () => {} },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  await waitFor(() => server.stops() >= 1, 5000, "attempt 1 stop frame");
  // Past the backoff (50 ms), well inside the grace (2000 ms): in the gate.
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(server.connections(), 1, "attempt 2 dispatched while the gate was pending");
  const abortedAt = Date.now();
  caller.abort();
  const settledError = await within(rejectionOf(handle.settled), 2000, "wrapper settled");
  assert.ok(settledError instanceof CopilotClientError);
  assert.match((settledError as Error).message, /capacity exceeded/);
  assert.ok(
    Date.now() - abortedAt < 1500,
    "the caller abort did not end the retry-gate wait early",
  );
  assert.equal(server.connections(), 1, "a retry was dispatched after the caller abort");
  // Attempt 1's teardown still rejects at its grace expiry (the stop was
  // ignored): the wrapper teardown carries that rejection.
  const teardownError = await within(rejectionOf(handle.teardown), 5000, "wrapper teardown");
  assert.ok(
    teardownError instanceof CopilotTeardownTimeoutError,
    `expected CopilotTeardownTimeoutError, got ${String(teardownError)}`,
  );
  assert.equal(server.connections(), 1);
  server.close();
  console.log("  ✓ R13 C3 caller abort during pending retry gate -> no retry, fails with attempt 1 error");
}

async function testWrapperHardCancelDuringPendingRetryGateBlocksRetry() {
  // Round-13 C3: same pending-gate setup as the caller-abort test, but the
  // WRAPPER's hardCancel fires while the gate waits on attempt 1's pending
  // teardown. The gate wait must end early, NO retry is dispatched, the
  // hardCancel fan-out must kill attempt 1's transport, and the wrapper
  // teardown must REJECT as unconfirmed (the invocation was sent and the
  // stop was never acked).
  const server = await startMockServer({
    reply: "end-of-request",
    stop: "ignore",
    transientResultFirstConnection: true,
  });
  let handle: CopilotTurnHandle | undefined;
  const runner = streamCopilotTurnWithRetry({
    profile: makeProfile(server.port),
    endpointBase: mockBase(server.port),
    prompt: "PROMPT",
    tone: null,
    signal: new AbortController().signal,
    retryDelayMs: 50,
    stopGraceMs: 2000,
    callbacks: { onText: () => {} },
    onTurnHandle: (h) => {
      handle = h;
    },
  });
  void runner.catch(() => {});
  assert.ok(handle, "onTurnHandle did not fire");
  await waitFor(() => server.stops() >= 1, 5000, "attempt 1 stop frame");
  await new Promise((r) => setTimeout(r, 200)); // inside the gate
  assert.equal(server.connections(), 1, "attempt 2 dispatched while the gate was pending");
  const cancelledAt = Date.now();
  handle.hardCancel!();
  handle.hardCancel!(); // idempotent
  const settledError = await within(rejectionOf(handle.settled), 2000, "wrapper settled");
  assert.equal((settledError as Error).message, "__CANCELLED__");
  assert.ok(
    Date.now() - cancelledAt < 1500,
    "the wrapper hardCancel did not end the retry-gate wait early",
  );
  assert.equal(server.connections(), 1, "a retry was dispatched despite the hardCancel");
  // The fan-out terminated attempt 1's transport; its close is unconfirmed
  // (invocation sent, no ack), so the wrapper teardown REJECTS.
  const teardownError = await within(rejectionOf(handle.teardown), 5000, "wrapper teardown");
  assert.ok(
    teardownError instanceof CopilotUnconfirmedTeardownError,
    `expected CopilotUnconfirmedTeardownError, got ${String(teardownError)}`,
  );
  await waitFor(() => server.serverCloses() >= 1, 2000, "attempt 1 socket terminated");
  assert.equal(server.connections(), 1);
  server.close();
  console.log("  ✓ R13 C3 wrapper hardCancel during pending retry gate -> no retry, teardown rejects");
}

async function testInternalErrorCompletion(licenseErrorCode?: string) {
  const terminals = ["matching", "foreign", "missing", "error"] as const;
  for (const end of terminals) {
    let sent = 0;
    const server = await startMockServer({
      reply: "partial", stop: "ack", internalErrorEnd: end, licenseErrorCode,
      onChatInvocation: () => { sent++; },
    });
    try {
      let handle: CopilotTurnHandle | undefined;
      const turn = streamCopilotTurnWithRetry({
        profile: makeProfile(server.port), endpointBase: mockBase(server.port),
        prompt: "test", tone: null, signal: new AbortController().signal, retryDelayMs: 5,
        callbacks: { onText: () => assert.fail("must not emit an answer") },
        onTurnHandle: h => { handle = h; },
      });
      assert.ok(handle);
      const closed = handle.teardown.then(() => true, () => false);
      if (licenseErrorCode) {
        await assert.rejects(within(turn, 4000, "model license refusal"), (error: unknown) =>
          error instanceof CopilotLicenseError && error.errorCode === licenseErrorCode);
      } else {
        await assert.rejects(within(turn, 4000, "internal error"), /InternalError/);
      }
      assert.equal(await within(closed, 4000, "close"), end === "matching", end);
      assert.equal(sent, 1);
    } finally {
      await server.close();
    }
  }
}

async function testDisengagedCompletion() {
  for (const end of ["matching", "foreign", "missing", "error", "result", "noid"] as const) {
    let sent = 0;
    const server = await startMockServer({
      reply: "partial", stop: "ack", disengagedEnd: end,
      onChatInvocation: () => { sent++; },
    });
    try {
      let handle: CopilotTurnHandle | undefined;
      const turn = streamCopilotTurnWithRetry({
        profile: makeProfile(server.port), endpointBase: mockBase(server.port),
        prompt: "synthetic disengagement test", tone: null,
        signal: new AbortController().signal, retryDelayMs: 5,
        callbacks: { onText: () => assert.fail("declined turn must not emit an answer") },
        onTurnHandle: h => { handle = h; },
      });
      assert.ok(handle);
      const closed = handle.teardown.then(() => true, () => false);
      // The runner must preserve the real refusal; teardown is independent.
      await assert.rejects(within(turn, 4000, "disengaged"), (e: unknown) =>
        e instanceof Error && e.constructor.name === "CopilotDisengagedError");
      assert.equal(await within(closed, 4000, "disengaged teardown"), end === "matching", end);
      assert.equal(sent, 1, "never retry a disengaged invocation");
      assert.equal(server.stops(), 0, "service has already declined the turn; no stop sent");
    } finally {
      await server.close();
    }
  }
}
async function testStructuredToolCatalog() {
  const offered = [{
    name: "tool_call",
    description: "Invoke one local tool.",
    inputSchema: {
      type: "object", required: ["calls"],
      properties: {
        calls: { type: "array", description: "One or more independent invocations", items: {
          type: "object", required: ["name", "arguments"],
          properties: { name: { type: "string" }, arguments: { type: "object" } },
        } },
      },
    },
  }];
  const catalog = buildToolCatalog(offered);
  const instructions = buildToolProtocolInstructions(catalog);
  assert.match(instructions, /calls:.*"name".*"arguments"/,
    "complex template must include actual nested fields");
  const expected = [{ name: "legal_health", arguments: {} }];
  const json = JSON.stringify(expected);
  for (const raw of ["calls: " + json, "calls: '" + json + "'", "calls: " + JSON.stringify(json)]) {
    let decoded: Record<string, unknown> | undefined;
    const decoder = new ToolCallDecoder(catalog.callable, () => {},
      call => { decoded = call.input; }, catalog.fenced);
    decoder.push("\x60\x60\x60tool_call\n" + raw + "\n\x60\x60\x60\n");
    decoder.finish();
    assert.deepEqual(decoded, { calls: expected }, raw);
  }
}
async function testAuthoritativeSnapshots() {
  const msg = (messageId:string, text:string) => ({author:"bot", messageId, text});
  const server = await startMockServer({reply:"end-of-request",stop:"ack",snapshotFrames:[
    {writeAtCursor:"Initial"},
    {messages:[msg("first","Initial draft")]},
    {writeAtCursor:" extra"},
    {messages:[msg("first","Final citation [1]")]},
    {messages:[msg("second"," repeated")]},
    {messages:[msg("third"," repeated")]},
    {messages:[msg("first","Final citation [2]")]},
    {messages:[msg("third","")]},
  ]});
  let latest:string | undefined;
  let legacy="";
  let handle:CopilotTurnHandle|undefined;
  let diagnostics: import("../src/bizchat/client.ts").NativeTurnDiagnostics | null | undefined;
  try {
    await within(streamCopilotTurnWithRetry({
      profile:makeProfile(server.port), endpointBase:mockBase(server.port),prompt:"PROMPT",tone:null,
      signal:new AbortController().signal,
      callbacks:{onText:(delta)=>{legacy+=delta;},onTextSnapshot:(text:string)=>{latest=text;},onQuotaObservation:observation=>{diagnostics=observation.diagnostics;}},
      onTurnHandle:h=>{handle=h;}
    }),5000,"snapshot turn");
    assert.equal(latest,"Final citation [2] repeated","authoritative replacements must not concatenate old snapshots");
    assert.equal(legacy,"","snapshot consumer must not also receive append-only text");
    assert.equal(diagnostics?.stream?.textEvents,7,"count accepted nonempty text events before downstream buffering");
    assert.equal(diagnostics?.stream?.receivedChars,73,"count revision text once rather than entire repeated snapshots");
    assert.ok(typeof diagnostics?.stream?.firstTextMs === "number");
    assert.ok(handle);
    await within(handle.teardown,5000,"snapshot teardown");
  } finally {server.close();}
}
async function testLegacyCrossMessageDuplicate() {
  const msg = (messageId:string,text:string) => ({author:"bot",messageId,text});
  const server = await startMockServer({reply:"end-of-request",stop:"ack",snapshotFrames:[
    {messages:[msg("first","hello world")]},
    {messages:[msg("copy","hello world")]},
    {messages:[msg("copy","hello world plus")]},
  ]});
  let legacy="";
  try {
    await within(streamCopilotTurnWithRetry({
      profile:makeProfile(server.port),endpointBase:mockBase(server.port),prompt:"PROMPT",tone:null,
      signal:new AbortController().signal,callbacks:{onText:(delta)=>{legacy+=delta;}},
    }),5000,"legacy duplicate turn");
    assert.equal(legacy,"hello world plus");
  } finally {server.close();}
}
async function testTerminalEvidence(kind: "close" | "noid" | "unbound-end" | "foreign" | "foreign-end" | "foreign-marker" | "tool" | "card") {
  const controller = new AbortController();
  const marker = "tool marker";
  const server = await startMockServer({
    reply: "partial", stop: "ack", wireFrames: id => {
      const update = (text: string, invocationId = id) => ({
        type: 2, invocationId, item: { messages: [{ author: "bot", text }] },
      });
      if (kind === "tool") return [update(marker)];
      if (kind === "card") return [update("verified"), { type: 2, invocationId: id,
        item: { messages: [{ author: "bot", messageType: "RenderCardRequest" }] } }];
      if (kind === "foreign-marker") return [
        { type: 2, invocationId: "999", item: { messages: [{ author: "bot", messageType: "Disengaged" }] } },
        update("verified"), { type: 3, invocationId: id },
      ];
      if (kind === "unbound-end") return [update("verified"),
        { type: 1, target: "update", arguments: [{ messages: [{ author: "bot", messageType: "EndOfRequest" }] }] }];
      if (kind === "foreign") return [update("foreign", "999"), update("verified"), { type: 3, invocationId: id }];
      if (kind === "foreign-end") return [
        { type: 2, invocationId: "999", item: { messages: [{ author: "bot", messageType: "EndOfRequest" }] } },
        update("verified"), { type: 3, invocationId: id },
      ];
      return [update("verified"), kind === "close" ? { type: 7 } : { type: 3 }];
    },
  });
  let handle: CopilotTurnHandle | undefined;
  let answer = "";
  try {
    await within(streamCopilotTurnWithRetry({
      profile: makeProfile(server.port), endpointBase: mockBase(server.port), prompt: "test", tone: null,
      signal: new AbortController().signal, stopSignal: controller.signal, mode: kind === "card" ? "tools" : undefined,
      callbacks: { onText: text => { answer += text; if (kind === "tool") controller.abort(); } },
      onTurnHandle: h => { handle = h; void h.teardown.catch(() => {}); },
    }), 4000, kind);
    assert.ok(handle);
    if (kind === "close" || kind === "noid" || kind === "unbound-end") {
      await assert.rejects(within(handle.teardown, 4000, kind), CopilotUnconfirmedTeardownError);
    } else {
      await within(handle.teardown, 4000, kind);
    }
    assert.equal(answer, kind === "tool" ? marker : "verified");
    if (kind === "tool" || kind === "card") assert.equal(server.stops(), 1);
  } finally {
    handle?.hardCancel();
    server.close();
  }
}
const tests: Array<[string, () => Promise<void>]> = [
  ["late success in account A cannot clear account B throttle", async () => {
    const a = makeProfile(0);
    const b = {...a, claims: {...a.claims, oid: "other-oid"}};
    const now = Date.now();
    noteThrottled(now, b);
    assert.equal(accountThrottledUntil(now, a), undefined);
    assert.equal(accountThrottledUntil(now, b), now + THROTTLE_HOLD_MS);
    noteServed(a);
    assert.equal(accountThrottledUntil(now, b), now + THROTTLE_HOLD_MS);
    noteServed(b);
    assert.equal(accountThrottledUntil(now, b), undefined);
  }],
  ["bare SignalR close cannot confirm teardown", () => testTerminalEvidence("close")],
  ["no-id completion cannot confirm teardown", () => testTerminalEvidence("noid")],
  ["unbound EndOfRequest cannot confirm teardown", () => testTerminalEvidence("unbound-end")],
  ["foreign stream text ignored", () => testTerminalEvidence("foreign")],
  ["foreign refusal ignored", () => testTerminalEvidence("foreign-marker")],
  ["RenderCardRequest in tools mode requires stop", () => testTerminalEvidence("card")],
  ["foreign EndOfRequest ignored", () => testTerminalEvidence("foreign-end")],
  ["type2 tool stream item still requires confirmed stop", () => testTerminalEvidence("tool")],
  ["Explicit model licence refusals are terminal account errors", async () => {
    for (const errorCode of ["ClaudeUnavailableForLicense", "PremiumModelUnavailableForLicense"]) {
      for (const paid of [false, true]) {
        const error = serviceResultError({value: "ForbiddenRequest", errorCode}, "Claude_Sonnet", 0, paid);
        assert.ok(error instanceof CopilotLicenseError);
        assert.equal(error.errorCode, errorCode);
        assert.equal(isAccountLevelError(error), true);
      }
    }
    assert.equal(serviceResultError({value: "ForbiddenRequest"}, "Claude_Sonnet"), null);
  }],
  ["legacy cross-message repeated content is deduplicated",testLegacyCrossMessageDuplicate],
  ["authoritative snapshots replace edits and preserve separate messages",testAuthoritativeSnapshots],
  ["Nested tool schemas and quoted JSON array arguments", testStructuredToolCatalog],
  ["Disengaged requires exact empty completion, preserves error, and never retries", testDisengagedCompletion],
  ["InternalError requires exact completion and never retries", testInternalErrorCompletion],
  ["Model license refusal requires exact completion and never retries",
    () => testInternalErrorCompletion("ClaudeUnavailableForLicense")],
  ["cancel -> stop-ack -> teardown resolves", testCancelStopAckResolvesTeardown],
  ["cancel -> no ack + open past grace -> teardown rejects", testCancelNoAckRejectsTeardown],
  ["normal completion -> teardown resolves", testNormalCompletionResolvesTeardown],
  ["teardown rejection does not settle the runner", testTeardownRejectionDoesNotTouchRunner],
  ["retry wrapper: unconfirmed attempt skips the retry", testRetryWrapperHandle],
  ["C1 pre-aborted signal settles both promises", testPreAbortedSignalSettlesBothPromises],
  ["C1 upload abort settles both promises", testUploadAbortSettlesBothPromises],
  ["C1 constructor throw settles both promises", testConstructorThrowSettlesBothPromises],
  ["C2 foreign stop-ack does not resolve teardown", testForeignStopAckDoesNotResolveTeardown],
  ["C3 watchdog rejection is authoritative", testWatchdogRejectionIsAuthoritative],
  ["C3/R11 hardCancel kills a live turn; close rejects", testHardCancelKillsLiveTurn],
  ["C4/R12 retry: unconfirmed attempt skips the retry", testRetryWrapperRejectsOnLingeringAttempt],
  ["C4/R11 retry wrapper hardCancel (double call) rejects", testRetryWrapperHardCancel],
  ["R11 error chat-completion local close rejects teardown", testErrorCompletionLocalCloseRejectsTeardown],
  ["R11 error stop-completion rejects teardown", testErrorStopCompletionRejectsTeardown],
  ["R11 hardCancel during stop-grace wait rejects", testHardCancelDuringStopGraceRejects],
  ["R11 hardCancel during upload resolves teardown", testHardCancelDuringUpload],
  ["R11 wrapper hardCancel during backoff blocks retry", testWrapperHardCancelDuringBackoffBlocksRetry],
  ["R11 retry wrapper happy path resolves teardown", testRetryWrapperTeardownResolvesWhenAttemptsConfirm],
  ["R12 C1 stop-ack rejects on error field presence", testStopAckRejectsOnFalsyErrorFieldPresence],
  ["R12 C2 no-id completion does not decide teardown", testNoIdCompletionAfterStopDoesNotResolveTeardown],
  ["R12 C3 retry waits while pending, skips on rejection", testRetryWaitsForPendingTeardownThenSkipsOnRejection],
  ["R12 C3 retry waits for resolution before dispatch", testRetryWaitsForTeardownResolutionBeforeDispatch],
  ["R12 C5 confirmed ack then hardCancel decides once", testConfirmedAckThenHardCancelDecidesOnce],
  ["R13 C1 non-Success stop result value rejects teardown", testStopAckRejectsOnNonSuccessResultValue],
  ["R13 C2 onInvocationSent seam fires exactly at invocation", testInvocationSentSeamFiresExactlyAtInvocation],
  ["R13 C2 retry gate fails closed without a handle", testRetryGateFailsClosedWhenInvocationSentWithoutHandle],
  ["R13 C2 control: pre-transport failure still retries", testRetryGateStillRetriesWhenNothingWasSent],
  ["R13 C3 caller abort during pending retry gate", testCallerAbortDuringPendingRetryGateBlocksRetry],
  ["R13 C3 wrapper hardCancel during pending retry gate", testWrapperHardCancelDuringPendingRetryGateBlocksRetry],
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
