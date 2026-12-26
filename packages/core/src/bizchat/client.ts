import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { isEncryptedToken } from "../index";
import { describeProfile, foreignAudience, type CopilotProfile } from "./profile";
import {
  combineMenus,
  parseModelMenus,
  parseToneSelector,
  prettyTone,
  type ModelEntry, type ParsedModelMenu, type ModelMenuGroup,
} from "./modelCatalog";
import { RunawayRepetitionGuard } from "./repetitionGuard";
import { bizChatLocale, formatMoment, t } from "./i18n";
import { debug, redactUrl, truncate } from "./logger";
import { noteServed, noteThrottled, THROTTLE_HOLD_MS } from "./throttle";
import { NEAR_OUTPUT_LIMIT_CHARS } from "./toolProtocol";

/** SignalR frame terminator (record separator, U+001E). */
const RS = String.fromCharCode(0x1e);

const DEFAULT_ENDPOINT_HOST = "wss://substrate.office.com";
const DEFAULT_ENDPOINT_PATH = "/m365Copilot/Chathub";

/**
 * The `scenario` of the Chathub URL says which licence the turn uses, and that
 * decides which models serve: `OfficeWebIncludedCopilot` is Copilot Chat (what
 * every Microsoft 365 account has), `OfficeWebPaidCopilot` with
 * `licenseType=Premium` a Microsoft 365 Copilot licence — the only one where
 * Claude Opus 5.5, Claude Sonnet 5 / 5.5 and GPT-6 answer (see
 * `PAID_ONLY_TONES` in modelCatalog.ts). An entitlement, not a bypass: without
 * the licence the paid scenario is refused (`InvalidCopilotLicense`).
 * (github.com/cramt/m365-copilot-proxy, docs/m365-copilot-api.md §5.)
 */
const INCLUDED_SCENARIO = "OfficeWebIncludedCopilot";
const PAID_SCENARIO = "OfficeWebPaidCopilot";
const PAID_LICENSE_TYPE = "Premium";
/** The personal Microsoft 365 subscriptions' (the accounts with an encrypted token). */
const CONSUMER_SCENARIO = "OfficeWebPremiumConsumerCopilot";

/** The `scenario` and `licenseType` the web app used, from the endpoint the browser side captured. */
export function capturedScenario(
  endpoint: string | null | undefined,
): { scenario: string; licenseType?: string } | undefined {
  if (!endpoint) return undefined;
  try {
    const params = new URL(endpoint.replace(/^wss?:/, "https:")).searchParams;
    const scenario = params.get("scenario");
    if (!scenario) return undefined;
    const licenseType = params.get("licenseType");
    return licenseType ? { scenario, licenseType } : { scenario };
  } catch {
    return undefined;
  }
}

/**
 * Which licence the account has, as far as the web app showed it: `paid` when
 * it ran on the paid scenario, `included` on Copilot Chat's, `unknown` when no
 * endpoint was captured (a token pasted by hand).
 */
export type AccountTier = "paid" | "included" | "unknown";

export function accountTier(profile: Pick<CopilotProfile, "endpoint">): AccountTier {
  const captured = capturedScenario(profile.endpoint);
  if (!captured) return "unknown";
  if (/paid/i.test(captured.scenario) || /premium/i.test(captured.licenseType ?? "")) return "paid";
  return /included/i.test(captured.scenario) ? "included" : "unknown";
}

/**
 * The scenario for a turn. Only models that need it go on the paid one: the
 * same tone can be a metered model there (Claude Sonnet is Sonnet 5.5, 80 turns
 * a day; GPT-6.1 Sol spends its own allowance), so the rest stay where they are
 * free. A paid turn reuses the names the web app sent, if it was the paid one.
 */
function scenarioFor(
  profile: CopilotProfile,
  paid: boolean,
): { scenario: string; licenseType?: string } {
  // A personal account has its own scenario, whatever the model.
  if (isEncryptedToken(profile.accessToken))
    return (
      capturedScenario(profile.endpoint) ?? {
        scenario: CONSUMER_SCENARIO,
        licenseType: PAID_LICENSE_TYPE,
      }
    );
  if (!paid) return { scenario: INCLUDED_SCENARIO };
  const captured = capturedScenario(profile.endpoint);
  return captured && accountTier(profile) === "paid"
    ? { scenario: captured.scenario, licenseType: captured.licenseType ?? PAID_LICENSE_TYPE }
    : { scenario: PAID_SCENARIO, licenseType: PAID_LICENSE_TYPE };
}

/**
 * Where every turn connects instead of BizChat while the extension's own
 * integration tests run: set only through the TestingApi that `activate`
 * returns in `ExtensionMode.Test`, so they can answer from a local mock.
 */
let testEndpointBase: string | undefined;

export function setTestEndpointBase(base: string | undefined): void {
  testEndpointBase = base;
}

/**
 * Temporary chats: `disableMemory=1` on the Chathub URL. The turn keeps its
 * context while it runs, but leaves no thread in the user's Copilot history.
 * Every turn here is a conversation of its own — each agent step, each
 * ghost-text suggestion — so without it that history fills up with them.
 * `m365copilot.history.save` turns it off. (github.com/cramt/m365-copilot-proxy,
 * docs/hypotheses.md §16 F28/F29: context kept, thread absent from the sidebar.)
 */
let temporaryChat = true;

export function setTemporaryChat(on: boolean): void {
  temporaryChat = on;
}

/**
 * What the web app's "Stop generating" button sends, on the same socket: a
 * `stop` invocation with its own id. The server acks with a completion frame
 * carrying THAT invocationId and drops the half-written answer; closing the
 * socket alone leaves it generating (captured from m365.cloud.microsoft by
 * cramt/m365-copilot-proxy). The id is constant, but the socket is one per
 * turn, so within a socket it unambiguously names THIS turn's stop invocation,
 * which is what the stop-ack correlation (round-10 C2) matches on.
 */
const STOP_INVOCATION_ID = "1";
const STOP_FRAME =
  JSON.stringify({ arguments: [{}], invocationId: STOP_INVOCATION_ID, target: "stop", type: 1 }) +
  RS;
/** How long to wait for that ack before closing anyway. */
const STOP_GRACE_MS = 2_000;

const HANDSHAKE_TIMEOUT_MS = 15_000;
const IDLE_TIMEOUT_MS = 90_000;
/** Hard ceiling on a single turn, independent of activity — IDLE_TIMEOUT_MS
 * alone never fires if the server keeps sending *something*, even a model
 * stuck in a degenerate repetition loop (observed: 30+ minutes of the same
 * garbage frame repeating, never idle for more than a second at a time). */
const MAX_TURN_MS = 5 * 60_000;

/** Bounded, content-free observations, not authoritative backend identity or billing. */
export interface NativeTurnDiagnostics {
  readonly scenario: string;
  readonly origins: readonly string[];
  readonly serviceVersion: string | null;
  readonly conversation: { readonly used: number; readonly max: number; readonly longDocSummaries: number | null } | null;
  readonly stream: { readonly firstTextMs: number | null; readonly textEvents: number; readonly receivedChars: number;
    readonly maxGapMs: number | null; readonly stallEvents: number } | null;
}
const NATIVE_SCENARIOS = new Set(["OfficeWebIncludedCopilot", "OfficeWebPaidCopilot", "OfficeWebPremiumConsumerCopilot"]);
export function normalizeNativeScenario(value: unknown): string {
  return typeof value === "string" && NATIVE_SCENARIOS.has(value) ? value : "unknown";
}
const NATIVE_ORIGINS = new Set(["officeweb", "DeepLeo", "TuringBot", "BotConnection", "EarlyProgress",
  "SuggestionsProviderService", "ExtensibleHintGenerator", "CreateFileExecutor"]);
const nativeCount = (n: unknown, max = 1_000_000_000): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= max;
const nativeObject = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;

/** Drop arbitrary metadata: only verified origin labels, numeric version, and bounded counters. */
export function normalizeNativeTurnDiagnostics(value: unknown): NativeTurnDiagnostics | null {
  const d = nativeObject(value);
  if (!d) return null;
  const scenario = normalizeNativeScenario(d.scenario);
  const origins = Array.isArray(d.origins)
    ? [...new Set(d.origins.slice(0,32).filter((v): v is string => typeof v === "string" && NATIVE_ORIGINS.has(v)))].sort()
    : [];
  const serviceVersion = typeof d.serviceVersion === "string" && /^\d{1,8}(?:\.\d{1,8}){1,5}$/.test(d.serviceVersion)
    ? d.serviceVersion : null;
  const c = nativeObject(d.conversation);
  const conversation = c && nativeCount(c.used,1_000_000) && nativeCount(c.max,1_000_000) && c.max > 0
    ? { used:c.used, max:c.max, longDocSummaries:nativeCount(c.longDocSummaries,1_000_000) ? c.longDocSummaries : null } : null;
  const s = nativeObject(d.stream);
  const stream = s && nativeCount(s.textEvents) && nativeCount(s.receivedChars) && nativeCount(s.stallEvents) &&
    s.stallEvents <= Math.max(0,s.textEvents-1) &&
    (s.textEvents ? nativeCount(s.firstTextMs) : s.firstTextMs === null) &&
    (s.textEvents > 1 ? nativeCount(s.maxGapMs) : s.maxGapMs === null)
    ? { firstTextMs:s.firstTextMs as number|null,textEvents:s.textEvents,receivedChars:s.receivedChars,
      maxGapMs:s.maxGapMs as number|null,stallEvents:s.stallEvents } : null;
  return {scenario,origins,serviceVersion,conversation,stream};
}

export interface QuotaObservation {
  /** Known provider counters only; missing is unknown, not unlimited or zero. */
  readonly accountDaily: number | null;
  readonly modelAllowances: Readonly<Record<string, number>>;
  readonly scenario: string;
  readonly observedAt: number;
  readonly diagnostics?: NativeTurnDiagnostics | null;
}
const KNOWN_MODEL_ALLOWANCE_KEYS = new Set([
  "ClaudeOpusQueryDaily", "ClaudeOpusQuery75",
  "ClaudeSonnet55QueryDaily", "ClaudeSonnet55QueryWeekly",
  "GPT61SolQueryDaily", "GPT61SolQueryWeekly",
  "GPT62SolQueryDaily", "GPT62SolQueryWeekly",
  "GPT61SolQueryDailyWord", "GPT61SolQueryWeeklyWord",
  "GPT62SolQueryDailyWord", "GPT62SolQueryWeeklyWord", "DeepResearch",
  "GPT63AstraQueryDaily", "GPT63AstraQueryWeekly",
]);

export interface StreamCallbacks {
  /** Observed final allowance counters (not quota entitlement or reset proof). */
  onQuotaObservation?: (observation: QuotaObservation) => void;
  /** Incremental assistant text. */
  onText: (delta: string) => void;
  /** Opt-in authoritative turn text. Replacements include earlier messages in
   * original order; when supplied, substitutes for append-only onText. */
  onTextSnapshot?: (text: string) => void;
  /** Called once when the turn is fully complete. */
  onDone?: () => void;
  /** Web pages the answer cites (web turns, see {@link TurnMode}). */
  onSources?: (sources: readonly WebSource[]) => void;
  /**
   * The model ran something in M365's own cloud sandbox (`/mnt/data`,
   * `/home/claude`…) — not on this machine, whatever it says next. `detail` is
   * the command or the step, as the service named it.
   */
  onRemoteWork?: (detail: string) => void;
  /** An image could not be attached (unsupported, too big, upload refused); the turn goes on without it. */
  onImageSkipped?: (reason: string) => void;
  /** A file could not be attached (unsupported, too big, upload refused); the turn goes on without it. */
  onFileSkipped?: (reason: string) => void;
}

/**
 * The two per-turn promises of the shared teardown contract, given to the
 * consumer through `onTurnHandle`:
 *
 * - `settled`: the runner promise. Fulfills when the turn completes, rejects
 *   when it fails or is cancelled.
 * - `teardown`: the REAL teardown signal (round-11 contract, round-12
 *   predicate). RESOLVES only on one of:
 *     (a) a stop-ack frame correlated to THIS turn's stop invocation (the
 *         completion frame carrying the stop invocation's own id, with no
 *         `error` FIELD present - round-12 C1: presence, not truthiness,
 *         decides, so any error field, even a falsy one, rejects instead;
 *         round-13 C1 wire evidence: two live captures of the real BizChat
 *         stop-ack, one per cancel path, both arrived with NO `error` field
 *         and `result.result.value` "Success", so presence-based rejection
 *         cannot break a legitimate ack, and an explicit non-"Success"
 *         result value rejects as well);
 *         a stale or foreign completion never resolves it;
 *     (b) a normal end-of-turn completion (the server's final completion
 *         frame: a completion or Close frame for the chat invocation, or its
 *         EndOfRequest marker) FOLLOWED BY the socket close;
 *     (c) an exit where no chat invocation ever left on the transport (the
 *         pre-socket exits: upload abort, constructor throw, pre-aborted
 *         signal; and pre-invocation failures such as a refused upgrade or a
 *         handshake timeout): no upstream operation exists to confirm.
 *   A socket close ALONE never resolves it. Any other close REJECTS it with
 *   {@link CopilotUnconfirmedTeardownError}: a local close/terminate without
 *   a correlated ack (including the close that follows a `hardCancel`), a
 *   bare remote close with no final completion frame, or an error-bearing
 *   stop completion. The stop grace (STOP_GRACE_MS) expiring with the
 *   transport still open REJECTS it with {@link CopilotTeardownTimeoutError}.
 *   Every rejection is authoritative: a later close or ack never overrides
 *   it. It never resolves on `settled` alone, and its rejection never
 *   settles the runner.
 * - `hardCancel`: idempotent force-cancel of the transport (see the member).
 *
 * A consumer that quarantines a conversation key (the local server) releases
 * it only when `teardown` has RESOLVED: never on `settled` alone, never on a
 * TTL, never on a teardown rejection. A local socket close proves nothing
 * about the upstream operation, which is why only the server's own frames
 * (the correlated stop-ack, the final completion frame) can confirm teardown.
 */
export interface CopilotTurnHandle {
  settled: Promise<void>;
  teardown: Promise<void>;
  /**
   * Round-10 C3, round-11 C3: idempotent force-cancel. Kills this turn's
   * transport NOW: terminates the socket without waiting for a stop-ack or
   * the stop grace, and settles the runner as cancelled (`__CANCELLED__`).
   * Safe to call any number of times, before or after either promise
   * settled; every call after the first is a no-op. Effective during every
   * phase: the uploads (the in-flight upload fetches are aborted), the
   * closing phases (the stop-grace wait and a close handshake in progress;
   * the socket is terminated even while CLOSING), and the retry wrapper's
   * backoff (no further attempt is dispatched after a wrapper hardCancel).
   * The local close that follows REJECTS `teardown` as unconfirmed (a local
   * close proves nothing about the upstream operation); an earlier teardown
   * REJECTION is authoritative and is never overridden.
   *
   * Optional in the type so consumers pinned to the round-9 shape
   * (`{ settled, teardown }`) keep compiling; `streamCopilotTurn` and
   * `streamCopilotTurnWithRetry` always provide it.
   */
  hardCancel?: () => void;
}

/** An image for the turn: a screenshot pasted in the chat, sent the way the web app sends one. */
export interface TurnImage {
  readonly mimeType: string;
  readonly data: Uint8Array;
}

/**
 * A document for the turn: uploaded to the account's OneDrive through Microsoft
 * Graph (not through BizChat's UploadFile, which is images only), then pointed
 * at from the chat message with a `LocalFile` annotation. `mimeType` travels
 * with the file for callers; the upload itself is validated by file extension.
 */
export interface TurnFile {
  readonly fileName: string;
  readonly mimeType: string;
  readonly data: Uint8Array;
}

/** Images per turn, and bytes per image (the web app's own limits are not public). */
export const MAX_TURN_IMAGES = 4;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_FILE_TYPES: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};

/**
 * Documents per turn and bytes per document. Microsoft documents 20 files per
 * conversation and 50 MB per file for Copilot uploads; the per-turn cap keeps
 * the last ones, like images do.
 */
export const MAX_TURN_FILES = 20;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
/**
 * The document extensions the Copilot upload path accepts (Microsoft's
 * documented list). Images (.png/.jpeg/…) are NOT here: they go through the
 * UploadFile image path above, not Graph.
 */
const DOCUMENT_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  "pdf",
  "docx",
  "xlsx",
  "pptx",
  "txt",
  "text",
  "json",
  "csv",
  "md",
]);
/** Graph base URL; overridable so tests can point the flow at a local mock. */
const DEFAULT_GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";
/**
 * Graph requires every chunk but the last to be a multiple of 320 KiB;
 * 13 x 320 KiB = 4,259,840 bytes, the chunk size the web app's uploads used.
 */
const GRAPH_CHUNK_BYTES = 13 * 320 * 1024;
/** The `Prefer` header the web app's createUploadSession call was captured with. */
const GRAPH_UPLOAD_PREFER = "ExtractTextOnCommit, pacToken=N";

/** What BizChat's final item says about a turn it did not run: `result: { value, errorCode?, message? }`. */
export interface ServiceResult {
  readonly value: string;
  readonly errorCode?: string;
  readonly message?: string;
}

export interface WebSource {
  readonly title: string;
  readonly url: string;
}

/**
 * - `tools` (default): the lean invocation the text tool protocol was built
 *   on — no BizChat plugins, so no web search (see {@link buildInvocationArgs}).
 * - `web`: the invocation the M365 Copilot web app itself sent, as captured by
 *   the browser extension/userscript, with its plugins (web search) and
 *   endpoint `variants`. For turns that need the internet and no tools: the
 *   `m365_web_search` tool and chat requests without tools.
 */
export type TurnMode = "tools" | "web";

export class CopilotClientError extends Error {}

// The service accepted the invocation. A completed transport does not make replay safe.
class CopilotInternalResultError extends CopilotClientError {}

/**
 * The stop grace (STOP_GRACE_MS) expired with the transport still open: the
 * upstream operation is NOT confirmed dead. This is the rejection
 * {@link CopilotTurnHandle.teardown} carries, and a consumer must not release
 * a quarantined conversation key on it.
 */
export class CopilotTeardownTimeoutError extends CopilotClientError {
  constructor(graceMs: number = STOP_GRACE_MS) {
    super(
      `stop grace expired after ${graceMs} ms with the socket still open; upstream teardown unconfirmed`,
    );
  }
}

/**
 * Round-11: the transport ended WITHOUT proof that the upstream operation
 * stopped. Covers every close that is neither a correlated stop-ack nor a
 * normal end-of-turn completion followed by the socket close: a local
 * close/terminate without a correlated ack (including the close that follows
 * a hardCancel), a bare remote close with no final completion frame, and an
 * error-bearing stop completion (round-12 C1: ANY `error` field present on
 * the stop completion, even a falsy one - the server refused or failed the
 * stop, so the operation may still be running; round-13 C1 wire evidence:
 * the real success ack carries no `error` field at all, and an explicit
 * non-"Success" `result.result.value` rejects as well). This is the rejection
 * {@link CopilotTurnHandle.teardown} carries for those cases, and a consumer
 * must not release a quarantined conversation key on it. Distinct from
 * {@link CopilotTeardownTimeoutError}, which is the stop grace expiring with
 * the socket still open.
 */
export class CopilotUnconfirmedTeardownError extends CopilotClientError {
  /** Why the teardown could not be confirmed, for diagnostics. */
  readonly reason: string;
  constructor(reason: string) {
    super(`upstream teardown unconfirmed: ${reason}`);
    this.reason = reason;
  }
}

/**
 * Raised when the server rejects the WebSocket upgrade with an auth status
 * (HTTP 401/403). Distinct from a generic client error so the caller can refresh
 * the model picker's "token needs re-capturing" state.
 */
export class CopilotAuthError extends CopilotClientError {
  readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** BizChat's own routing: the `tone` the web app sends for "Auto". */
export const AUTO_TONE = "magic";

/**
 * The service did not run the model (`tone`) that was asked for: it rejected
 * the turn, or answered with its canned "I can't help with that" reply instead
 * of the model — a message with `contentOrigin: "BotConnection"`, where a
 * real answer comes from the model pipeline. A tone the service knows is not
 * necessarily live for this account: new models roll out in phases, and the
 * Anthropic/OpenAI ones need the tenant admin to enable them. Not retried —
 * the same tone would fail again.
 */
export class CopilotModelUnavailableError extends CopilotClientError {
  readonly tone: string;
  readonly serverReply: string;
  constructor(tone: string, serverReply: string, message?: string) {
    super(
      message ?? t("client.error.modelUnavailable", prettyTone(tone), truncate(serverReply, 200)),
    );
    this.tone = tone;
    this.serverReply = serverReply;
  }
}

/**
 * A model that needs a Microsoft 365 Copilot licence (the paid scenario), on an
 * account the service says does not have one: the model is flagged like any
 * unavailable one, with that reason; the account's other models still work.
 */
export class CopilotPremiumRequiredError extends CopilotModelUnavailableError {
  constructor(tone: string, serverReply: string) {
    super(tone, serverReply, t("client.error.premiumRequired", prettyTone(tone)));
  }
}

/** " M365 Copilot said: “…”" after a message, when the service said something. */
function serverSaid(message: string): string {
  const text = message.replace(/\s+/g, " ").trim();
  return text ? t("client.error.serverSaid", truncate(text, 300)) : "";
}

/**
 * M365 is throttling the account: the turn came back with `result.value:
 * "Throttled"` (`errorCode: "PerUserThrottled"`), or a completion error that
 * says so. Not retried — retrying only extends it — and recorded in
 * throttle.ts, so that automatic requests wait it out.
 */
export class CopilotThrottledError extends CopilotClientError {
  readonly errorCode: string;
  readonly serverMessage: string;
  /** When automatic requests may resume (epoch ms). */
  readonly until: number;
  constructor(errorCode: string, serverMessage: string, until: number) {
    super(t("client.error.throttled", formatMoment(until)));
    this.errorCode = errorCode;
    this.serverMessage = serverMessage;
    this.until = until;
  }
}

/** Which allowance a priority-access refusal is about. */
export type QuotaWindow = "day" | "week";

/**
 * A metered model's priority access is used up (`result.value: "OutOfCredits"`):
 * Claude Opus 5.5 has 40 turns a day and 75 a week, Claude Sonnet 5.5 80 a day,
 * one per turn whatever its size (cramt/m365-copilot-proxy, docs §24 F55, §26).
 * Every later turn on that model is refused until the reset, so it is not
 * retried and the model is flagged until then.
 */
export class CopilotQuotaExhaustedError extends CopilotClientError {
  readonly tone: string | null;
  readonly serverMessage: string;
  readonly window: QuotaWindow;
  readonly scope: "account" | "model" | "unknown";
  readonly resetSource = "estimated" as const;
  /** When the allowance refills (epoch ms): midnight UTC, the weekly one on Monday. */
  readonly resetsAt: number;
  constructor(tone: string | null, serverMessage: string, window: QuotaWindow, resetsAt: number,
    scope: "account" | "model" | "unknown" = tone ? "model" : "unknown") {
    super(
      t(
        window === "week" ? "client.error.quotaWeek" : "client.error.quotaDay",
        tone ? prettyTone(tone) : "M365 Copilot",
        formatMoment(resetsAt),
      ),
    );
    this.tone = tone;
    this.serverMessage = serverMessage;
    this.window = window;
    this.resetsAt = resetsAt;
    this.scope = scope;
  }
}

/**
 * The service says the account has no valid licence for the request
 * (`errorCode: "InvalidCopilotLicense"`, "It looks like you don't have a valid
 * licence…"). About the account, not the model: nothing is flagged, nothing
 * retried.
 */
export class CopilotLicenseError extends CopilotClientError {
  readonly errorCode: string;
  readonly serverMessage: string;
  constructor(errorCode: string, serverMessage: string) {
    super(t("client.error.license"));
    this.errorCode = errorCode;
    this.serverMessage = serverMessage;
  }
}

/**
 * The service's safety filter declined to answer (a bot message with
 * `messageType: "Disengaged"` and no text). Raised as an error, not as text,
 * so that no feature takes the notice for the model's answer (an inline edit
 * would write it into the code). Not retried: the same request disengages again.
 */
export class CopilotDisengagedError extends CopilotClientError {
  constructor() {
    super(t("client.error.disengaged"));
  }
}

/** Errors about the account or the request as a whole: no retry, no fallback, no model to blame. */
export function isAccountLevelError(error: unknown): boolean {
  return (
    error instanceof CopilotThrottledError ||
    error instanceof CopilotQuotaExhaustedError ||
    error instanceof CopilotLicenseError ||
    error instanceof CopilotDisengagedError
  );
}

/** The weekly allowance names the week or Monday (in English or Spanish); otherwise it is today's. */
export function quotaWindowOf(text: string): QuotaWindow {
  return /\bweek|monday|semana|lunes/i.test(text) ? "week" : "day";
}

/** When an allowance refills: the next midnight UTC, or the next Monday at midnight UTC for the weekly one. */
export function quotaResetAt(window: QuotaWindow, now = Date.now()): number {
  const today = new Date(now);
  const days = window === "week" ? (8 - today.getUTCDay()) % 7 || 7 : 1;
  return Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + days);
}

/** A canned refusal that is about priority access (when the result does not say `OutOfCredits`). */
const PRIORITY_ACCESS_TEXT = /priority access|acceso prioritario/i;
/** A canned refusal about the licence ("It looks like you don't have a valid licence…"). */
const LICENCE_TEXT = /valid licen[cs]e|licencia válida/i;

/**
 * The specific error for a turn the service did not run, when its result says
 * why: throttled, priority access used up, no valid licence. Null for any other
 * result (the generic "rejected the request" handling applies).
 */
export function serviceResultError(
  result: ServiceResult,
  tone: string | null,
  now = Date.now(),
  paid = false,
): CopilotClientError | null {
  const message = result.message ?? "";
  if (result.value === "Throttled" || result.errorCode === "PerUserThrottled") {
    return new CopilotThrottledError(
      result.errorCode || result.value,
      message,
      now + THROTTLE_HOLD_MS,
    );
  }
  if (result.value === "OutOfCredits") {
    if (result.errorCode === "TotalTurnDailyQuotaExhausted")
      return new CopilotQuotaExhaustedError(null, message, "day", quotaResetAt("day", now), "account");
    const window = quotaWindowOf(message);
    return new CopilotQuotaExhaustedError(tone, message, window, quotaResetAt(window, now));
  }
  if (
    result.errorCode === "ClaudeUnavailableForLicense" ||
    result.errorCode === "PremiumModelUnavailableForLicense"
  ) {
    return new CopilotLicenseError(result.errorCode, message);
  }
  if (result.errorCode === "InvalidCopilotLicense" || result.value === "InvalidCopilotLicense") {
    // On the paid scenario it is about the model the turn needed it for.
    if (paid && tone)
      return new CopilotPremiumRequiredError(tone, message || result.errorCode || result.value);
    return new CopilotLicenseError(result.errorCode || result.value, message);
  }
  return null;
}

/**
 * What the service said about a turn besides its text, for the deep-debug
 * trace: which back-end answered (`contentOrigin`), the classifier scores on the
 * bot's messages (`dea_violation` climbs before a Disengaged), the priority
 * access left (`throttling.metering`, only on the paid scenario), the
 * conversation's message counter, the final `result`, and any work the model did
 * in its own sandbox. Collecting it is a few property reads per frame.
 */
export class TurnSummary {
  readonly origins = new Set<string>();
  /** Highest score per classifier component. */
  readonly scores = new Map<string, number>();
  /** Priority access left per allowance (`remainingAllowance`). */
  readonly metering = new Map<string, number>();
  readonly remoteWork: string[] = [];
  offense: string | undefined;
  result: { value: string; errorCode?: string; serviceVersion?: string } | undefined;
  conversation: string | undefined;
  turnState: string | undefined;
  scenario = INCLUDED_SCENARIO;
  chars = 0;
  private conversationCounters: NativeTurnDiagnostics["conversation"] = null;
  private textEvents = 0;
  private receivedChars = 0;
  private firstTextMs: number | null = null;
  private lastTextAt: number | null = null;
  private maxGapMs: number | null = null;
  private stallEvents = 0;
  private readonly startedAt: number;
  constructor(startedAt = performance.now()) { this.startedAt = startedAt; }

  /** Local accepted text-event telemetry, independent of downstream buffering.
   * Stalls are gaps of at least one second, not provider-reported token rates. */
  noteText(chars: number, at = performance.now()): void {
    if (!nativeCount(chars) || chars === 0 || !Number.isFinite(at) ||
        at < this.startedAt || (this.lastTextAt !== null && at < this.lastTextAt)) return;
    this.firstTextMs ??= Math.round(at-this.startedAt);
    if (this.lastTextAt !== null) {
      const gap = Math.round(at-this.lastTextAt);
      this.maxGapMs = Math.max(this.maxGapMs ?? 0,gap);
      if (gap >= 1000) this.stallEvents++;
    }
    this.lastTextAt = at;
    this.textEvents++;
    this.receivedChars += chars;
  }

  /** One `arguments[]` entry of an update, or a stream item. */
  observe(payload: Record<string, unknown>): void {
    const throttling = payload.throttling;
    if (throttling && typeof throttling === "object") {
      const record = throttling as Record<string, unknown>;
      const used = record.numUserMessagesInConversation;
      const max = record.maxNumUserMessagesInConversation;
      // Partial/invalid throttling updates do not erase the last complete observed pair.
      if (nativeCount(used,1_000_000) && nativeCount(max,1_000_000) && max > 0) {
        this.conversationCounters = {used,max,longDocSummaries:nativeCount(record.numLongDocSummaryUserMessagesInConversation,1_000_000)
          ? record.numLongDocSummaryUserMessagesInConversation : null};
        this.conversation = `${used}/${max}`;
      }
      const metering = record.metering;
      if (metering && typeof metering === "object") {
        for (const [key, value] of Object.entries(metering as Record<string, unknown>)) {
          const left =
            value && typeof value === "object"
              ? (value as { remainingAllowance?: unknown }).remainingAllowance
              : undefined;
          // Normalize observed counts only. A missing counter is not zero,
          // and malformed newer observations must not retain a stale count.
          if (!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(key)) continue;
          if (typeof left === "number" && Number.isSafeInteger(left) &&
              left >= 0 && left <= 1_000_000) {
            if (this.metering.has(key) || this.metering.size < 32)
              this.metering.set(key, left);
          } else {
            this.metering.delete(key);
          }
        }
      }
    }
    const result = payload.result;
    if (result && typeof result === "object") {
      const record = result as Record<string, unknown>;
      if (typeof record.value === "string") {
        this.result = {
          value: record.value,
          ...(typeof record.errorCode === "string" ? { errorCode: record.errorCode } : {}),
          ...(typeof record.serviceVersion === "string"
            ? { serviceVersion: record.serviceVersion }
            : {}),
        };
      }
    }
    if (typeof payload.turnState === "string") this.turnState = payload.turnState;
    if (Array.isArray(payload.messages)) {
      for (const message of payload.messages) {
        if (message && typeof message === "object")
          this.observeMessage(message as Record<string, unknown>);
      }
    }
  }

  private observeMessage(message: Record<string, unknown>): void {
    if (message.author !== "bot") return;
    if (typeof message.contentOrigin === "string" && message.messageType === undefined)
      this.origins.add(message.contentOrigin);
    if (typeof message.offense === "string") this.offense = message.offense;
    if (typeof message.turnState === "string") this.turnState = message.turnState;
    if (!Array.isArray(message.scores)) return;
    for (const entry of message.scores) {
      if (!entry || typeof entry !== "object") continue;
      const { component, score } = entry as { component?: unknown; score?: unknown };
      if (typeof component !== "string" || typeof score !== "number") continue;
      this.scores.set(
        component,
        Math.max(score, this.scores.get(component) ?? Number.NEGATIVE_INFINITY),
      );
    }
  }

  quotaObservation(observedAt = Date.now()): QuotaObservation {
    const modelAllowances = Object.fromEntries([...this.metering].filter(([key]) => KNOWN_MODEL_ALLOWANCE_KEYS.has(key)));
    return {
      accountDaily: this.metering.get("TotalTurnUsageDaily") ?? null,
      modelAllowances,
      scenario: normalizeNativeScenario(this.scenario),
      observedAt,
      diagnostics: normalizeNativeTurnDiagnostics({
        scenario:this.scenario,origins:[...this.origins],serviceVersion:this.result?.serviceVersion,
        conversation:this.conversationCounters,stream:{firstTextMs:this.firstTextMs,textEvents:this.textEvents,
          receivedChars:this.receivedChars,maxGapMs:this.maxGapMs,stallEvents:this.stallEvents},
      }),
    };
  }

  /** The one line the trace shows at the end of the turn. */
  line(): string {
    const parts = [`origin=${[...this.origins].join("+") || "-"}`];
    for (const [component, score] of this.scores)
      parts.push(`${component}=${score.toExponential(1)}`);
    if (this.offense) parts.push(`offense=${this.offense}`);
    parts.push(
      `result=${this.result ? [this.result.value, this.result.errorCode].filter(Boolean).join("/") : "-"}`,
    );
    if (this.metering.size > 0) {
      parts.push(
        `metering: ${[...this.metering].map(([key, left]) => `${key}=${left}`).join(", ")}`,
      );
    }
    if (this.conversation) parts.push(`messages=${this.conversation}`);
    parts.push(`scenario=${this.scenario}`, `chars=${this.chars}`);
    if (this.chars >= NEAR_OUTPUT_LIMIT_CHARS) parts.push("near the ~12k-char output limit");
    if (this.remoteWork.length > 0) parts.push(`remote sandbox: ${this.remoteWork.length} step(s)`);
    return parts.join(" · ");
  }

  toJSON(): Record<string, unknown> {
    return {
      contentOrigins: [...this.origins],
      scores: Object.fromEntries(this.scores),
      offense: this.offense ?? null,
      result: this.result ?? null,
      metering: Object.fromEntries(this.metering),
      messagesInConversation: this.conversation ?? null,
      turnState: this.turnState ?? null,
      scenario: this.scenario,
      charsEmitted: this.chars,
      nearOutputLimit: this.chars >= NEAR_OUTPUT_LIMIT_CHARS,
      remoteSandbox: this.remoteWork,
    };
  }
}

/**
 * A `Progress` message about work the model did in M365's own cloud sandbox:
 * "Coding and executing" (`contentType: "Code"`, the command in `hiddenText`) or
 * a file it made there (`contentOrigin: "CreateFileExecutor"`). GPT-6 Sol and
 * Claude Sonnet 5 do it on their own (cramt/m365-copilot-proxy, §5).
 */
function remoteWorkOf(message: Record<string, unknown>): string | null {
  const origin = message.contentOrigin;
  if (message.contentType !== "Code" && origin !== "CreateFileExecutor") return null;
  const detail = [message.hiddenText, message.text].find(
    (value) => typeof value === "string" && value.trim(),
  );
  return typeof detail === "string" ? truncate(detail.trim(), 300) : String(origin ?? "Code");
}

/**
 * Told whether each forced `tone` worked: the model registry flags the ones that
 * do not — until `until` (epoch ms) when the service said when they come back.
 */
export type ModelOutcomeListener = (
  tone: string,
  available: boolean,
  reason: string | undefined,
  until: number | undefined,
  profile: CopilotProfile,
) => void;
let modelOutcomeListener: ModelOutcomeListener | undefined;

/** Set (or clear, with undefined) the one listener for model outcomes. */
export function onModelOutcome(listener: ModelOutcomeListener | undefined): void {
  modelOutcomeListener = listener;
}

/** Told when the service refuses a token (401): nothing else can tell it has died. */
export type TokenRejectedListener = (accessToken: string) => void;
let tokenRejectedListener: TokenRejectedListener | undefined;

/** Set (or clear, with undefined) the one listener for rejected tokens. */
export function onTokenRejected(listener: TokenRejectedListener | undefined): void {
  tokenRejectedListener = listener;
}

/** A rejection that says nothing about the model: retry later instead of flagging it. */
const TRANSIENT_REJECTION = /thrott|rate.?limit|too many|capacity|busy|timeout|try again|429|503/i;

/** Map a rejected WS upgrade status to an accurate, actionable client error. */
function describeUpgradeFailure(
  status: number,
  statusMessage: string,
  token: string,
): CopilotClientError {
  // A token for another service (pasted by hand) explains the rejection better
  // than "expired": the fix is copying the right one, not re-capturing.
  const audience = status === 401 || status === 403 ? foreignAudience(token) : null;
  if (audience) return new CopilotAuthError(t("client.error.foreignAudience", audience), status);
  if (status === 401) {
    // A personal account's next token only comes from chatting, and by itself.
    const message = isEncryptedToken(token) ? "client.error.401.personal" : "client.error.401";
    return new CopilotAuthError(t(message), status);
  }
  if (status === 403) return new CopilotAuthError(t("client.error.403"), status);
  if (status === 429) return new CopilotClientError(t("client.error.429"));
  return new CopilotClientError(
    t("client.error.upgrade", `${status}${statusMessage ? ` ${statusMessage}` : ""}`),
  );
}

/** Conversation and routing affinity shared by the turns of one agent loop. */
export interface CopilotConversation {
  conversationId: string;
  sessionKey: string;
  isStartOfSession: boolean;
}

export function createCopilotConversation(): CopilotConversation {
  return { conversationId: randomUUID(), sessionKey: randomUUID(), isStartOfSession: true };
}

/**
 * A single Copilot turn over the BizChat/Sydney WebSocket. We open one socket
 * per turn (mirroring the web app), replay the captured invocation frame with
 * the user's prompt and chosen `tone`, then stream the reply.
 *
 * The returned promise is the runner promise (`settled` in the shared
 * contract). The real teardown signal travels through the `onTurnHandle`
 * option: `teardown` resolves only on a correlated stop-ack, on a normal
 * end-of-turn completion followed by the socket close, or when no chat
 * invocation ever left on the transport; any other close rejects it as
 * unconfirmed. See {@link CopilotTurnHandle} for the full contract.
 *
 * Round-13 C3, teardown liveness across every exit path (each settles
 * `teardown` exactly once through the resolveTeardownOnce/rejectTeardownOnce
 * guards, or is abortable via the handle's hardCancel):
 *   - pre-socket returns (upload-phase throw, signal already aborted or
 *     hardCancel requested after the uploads, WebSocket constructor throw):
 *     both promises are settled inline, teardown RESOLVES (no transport ever
 *     existed);
 *   - the defensive catch around runTurn: rejects the runner and closes the
 *     socket, whose once("close") decider settles teardown;
 *   - every in-turn exit (frame-driven complete/reject/error/service-result/
 *     disengaged, repetition guard, idle/turn/handshake timers, caller
 *     signal, stopSignal, hardCancel) funnels through fail()/succeed(), which
 *     settle the runner once (the `settled` guard) and route teardown to:
 *     an immediate resolution when no invocation was sent, else the
 *     correlated stop-ack (resolve), an error-bearing or non-Success stop
 *     completion (reject), the stop-grace watchdog (reject + terminate), or
 *     the socket close decider (normal end, confirmed InternalError end,
 *     or no invocation sent; otherwise reject);
 *   - the plain close path (cleanup with stopServer=false, e.g. after a
 *     normal completion) has no explicit watchdog, but the ws transport
 *     bounds it: its own closeTimeout (30 s default) terminates a socket
 *     whose peer ignores the closing handshake and emits "close", so the
 *     decider still settles teardown; a hardCancel terminates it earlier,
 *     even mid-handshake (CLOSING state included).
 * No exit can leave teardown pending indefinitely.
 */
export async function streamCopilotTurn(options: {
  profile: CopilotProfile;
  prompt: string;
  /** `tone` override, or null to reuse the captured template's tone. */
  tone: string | null;
  callbacks: StreamCallbacks;
  signal: AbortSignal;
  /** Optional diagnostics sink; defaults to a no-op (keeps the client pure). */
  log?: (message: string) => void;
  /**
   * Host + path to connect to, overriding {@link DEFAULT_ENDPOINT_HOST}. Exists
   * so the tests can point a turn at a local mock BizChat server; production
   * never sets it.
   */
  endpointBase?: string;
  /** Omit for an independent turn; agent loops keep this object across steps. */
  conversation?: CopilotConversation;
  /** See {@link TurnMode}. */
  mode?: TurnMode;
  /** Images to attach (uploaded first, like the web app does with a pasted one). */
  images?: readonly TurnImage[];
  /** Documents to attach (uploaded to OneDrive through Graph first, then annotated). */
  files?: readonly TurnFile[];
  /**
   * A Microsoft Graph access token with `Files.ReadWrite`, or a callback that
   * returns one — required when `files` are present. Core never acquires tokens
   * itself: the host resolves it (device-code cache, `--graph-token`, …) and
   * hands it over, as a string or a lazy provider. Without it every file is
   * skipped (see {@link StreamCallbacks.onFileSkipped}) and the turn goes on.
   */
  graphAccessToken?: string | (() => Promise<string>);
  /** See {@link uploadFiles}'s `driveBaseUrl`: overrides the upload endpoint prefix. */
  driveBaseUrl?: string;
  /**
   * Ends the turn early, successfully, when aborted: the server is told to stop
   * (the stop frame) and the turn resolves with what arrived. For a tool call
   * that is already complete — whatever the model writes after it is ignored,
   * and can run for minutes. `signal`, by contrast, cancels.
   */
  stopSignal?: AbortSignal;
  /**
   * Given this turn's {@link CopilotTurnHandle} synchronously, before any
   * upload or socket work. A callback rather than a changed return type, so
   * existing `await streamCopilotTurn(...)` callers keep working unchanged.
   * Consumers that quarantine a conversation key (the local server) pass it
   * to learn when the upstream transport is really dead, and can force-kill
   * the transport through the handle's `hardCancel`. Note the returned
   * promise is the async function's own promise over `handle.settled`: a
   * caller that only uses the handle must still attach a handler to the
   * returned promise.
   */
  onTurnHandle?: (handle: CopilotTurnHandle) => void;
  /**
   * Internal seam (round-13 C2): called synchronously at the exact point the
   * chat invocation leaves on the transport, so a wrapper can know an
   * upstream operation may exist INDEPENDENTLY of handle delivery. The retry
   * gate uses it to fail closed on the old-core shape (an invocation sent
   * with no handle delivered) instead of trusting that a missing handle
   * means no transport work happened. Never throws into the turn: a throwing
   * callback is logged and swallowed, like `onTurnHandle`.
   */
  onInvocationSent?: () => void;
  /**
   * Test seam: overrides the stop grace (STOP_GRACE_MS) so tests can expire
   * the watchdog in milliseconds instead of waiting out the real 2 s.
   * Production never sets it.
   */
  stopGraceMs?: number;
}): Promise<void> {
  const { profile, prompt, tone, callbacks, signal } = options;
  const log = options.log ?? (() => {});
  const mode = options.mode ?? "tools";
  // `tone` may name the paid scenario (`Claude_Sonnet@paid`); BizChat gets the bare tone.
  const selector = tone ? parseToneSelector(tone) : null;
  const wireTone = selector?.tone ?? null;
  const scenario = scenarioFor(profile, selector?.paid ?? false);

  // The URL and invocation must agree; routing affinity must also survive
  // reconnects so subsequent turns reach the same regional conversation.
  const conversation = options.conversation ?? createCopilotConversation();
  const { conversationId, sessionKey, isStartOfSession } = conversation;
  // One fresh request id per turn, shared by the URL's clientrequestid and the
  // invocation's requestId/clientCorrelationId/message.requestId; the captured
  // web app invocation carries the same value in all of them.
  const requestId = randomUUID();
  const base =
    options.endpointBase ?? testEndpointBase ?? `${DEFAULT_ENDPOINT_HOST}${DEFAULT_ENDPOINT_PATH}`;
  const url = buildEndpoint(profile, conversationId, sessionKey, requestId, base, mode, scenario);
  // The chat invocation's id. Distinct from STOP_INVOCATION_ID ("1") so a
  // completion for one can never be mistaken for the other (round-12 C2);
  // declared as string so the correlation guards compare as strings.
  const invocationId: string = "0";
  const invocationType = profile.invocationType || 4;

  log(t("log.newTurn"));
  log(`endpoint: ${redactUrl(url)}`);
  log(
    `invocationType=${invocationType}, tone=${wireTone ?? AUTO_TONE}, scenario=${scenario.scenario}, mode=${mode}`,
  );
  log(`origin=${profile.origin}`);

  // Deep-debug trace of this turn: one scope per turn, so interleaved turns
  // (sub-agents run in parallel) can be told apart in the log.
  const scope = `ws#${conversationId.slice(0, 8)}`;
  const startedAt = Date.now();
  const since = () => `+${Date.now() - startedAt}ms`;
  let framesIn = 0;
  let charsIn = 0;
  let firstTextAt: number | undefined;
  debug(
    scope,
    `turn start (mode=${mode}, tone=${wireTone ?? AUTO_TONE}, scenario=${scenario.scenario})`,
    () => ({
      mode,
      tone: wireTone ?? `${AUTO_TONE} (auto)`,
      scenario,
      images: options.images?.length ?? 0,
      files: options.files?.length ?? 0,
      invocationType,
      conversationId,
      promptChars: prompt.length,
      endpoint: redactUrl(url),
      timeoutsMs: { handshake: HANDSHAKE_TIMEOUT_MS, idle: IDLE_TIMEOUT_MS, turn: MAX_TURN_MS },
      profile: describeProfile(profile),
    }),
  );

  // The shared contract's per-turn handle. Both promises are created up
  // front so `onTurnHandle` fires synchronously, before any upload or socket
  // work; the runner promise is wired to `settledPromise` below.
  let resolveSettled!: () => void;
  let rejectSettled!: (error: unknown) => void;
  const settledPromise = new Promise<void>((resolve, reject) => {
    resolveSettled = resolve;
    rejectSettled = reject;
  });
  let resolveTeardown!: () => void;
  let rejectTeardown!: (error: Error) => void;
  const teardownPromise = new Promise<void>((resolve, reject) => {
    resolveTeardown = resolve;
    rejectTeardown = reject;
  });
  // A teardown rejection must never take down a caller that only awaits the
  // runner promise: mark it handled here. A consumer holding the promise
  // still sees the rejection when it awaits it.
  void teardownPromise.catch(() => {});
  // Round-10 C3: teardown settles exactly once, and a REJECTION is
  // authoritative: a close event that arrives after the watchdog rejected
  // must not retroactively resolve it. Every settle site goes through these
  // two guards.
  let teardownDecided = false;
  const resolveTeardownOnce = (why: string): void => {
    if (teardownDecided) return;
    teardownDecided = true;
    debug(scope, `teardown: resolved (${why}) ${since()}`);
    resolveTeardown();
  };
  const rejectTeardownOnce = (error: Error, why: string): void => {
    if (teardownDecided) return;
    teardownDecided = true;
    debug(scope, `teardown: rejected (${why}) ${since()}`);
    rejectTeardown(error);
  };
  // Round-11 C1: the teardown resolution state. `normalCompletion` is set
  // when the server's final completion frame ended the turn normally (see
  // the onComplete handler below); `invocationSent` when the chat invocation
  // left on this transport. A socket close resolves teardown only when
  // a normal end or a correlated end after InternalError was observed, or no
  // invocation was ever sent (no upstream operation exists to confirm); any
  // other close rejects it as unconfirmed.
  let normalCompletion = false;
  let awaitingNormalEnd = false;
  let awaitingErrorEnd = false;
  let confirmedErrorEnd = false;
  let invocationSent = false;
  // Round-11 C3: hardCancel must be effective DURING the upload phase, not
  // only after it, so the uploads wait on a phase signal that aborts on
  // either the caller's signal or a hardCancel request.
  const phaseController = new AbortController();
  const onCallerAbort = () => phaseController.abort();
  if (signal.aborted) phaseController.abort();
  else signal.addEventListener("abort", onCallerAbort, { once: true });
  // Round-10 C3: the consumer's force-cancel. Idempotent. Before the socket
  // exists it only records the request (the pre-socket exits below honor it);
  // once runTurn has wired `hardCancelTransport`, it terminates the socket.
  let hardCancelRequested = false;
  let hardCancelTransport: (() => void) | undefined;
  const hardCancel = (): void => {
    if (hardCancelRequested) return;
    hardCancelRequested = true;
    debug(scope, `hardCancel requested ${since()}`);
    // Round-11 C3: interrupt the upload phase too, if it is still running.
    phaseController.abort();
    hardCancelTransport?.();
  };
  const stopGraceMs = options.stopGraceMs ?? STOP_GRACE_MS;
  try {
    options.onTurnHandle?.({
      settled: settledPromise,
      teardown: teardownPromise,
      hardCancel,
    });
  } catch (error) {
    debug(
      "ws",
      `onTurnHandle callback threw: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // Round-10 C1: every pre-socket exit must settle BOTH handle promises.
  // The uploads are the only awaits before the socket exists, so an
  // unexpected throw here (a bug, a host callback misbehaving) would
  // otherwise leave `settled` and `teardown` pending forever for a consumer
  // holding the handle. No transport was ever created, so teardown RESOLVES.
  let imageAnnotations: Record<string, unknown>[];
  let fileAnnotations: Record<string, unknown>[];
  try {
    // Pasted images go up first, tied to this conversation; the chat message
    // then points at them. One that fails is left out, not the whole turn.
    imageAnnotations = await uploadImages({
      images: options.images ?? [],
      uploadUrl: uploadUrlFor(base),
      profile,
      conversationId,
      scenario: scenario.scenario,
      signal: phaseController.signal,
      scope,
      onSkipped: (reason) => {
        log(t("log.imageSkipped", reason));
        callbacks.onImageSkipped?.(reason);
      },
    });
    // Documents take a completely different road: a Graph upload session on
    // the account's OneDrive, then chunked PUTs (see uploadFiles). Their
    // annotations merge with the images' before the chat message carries them.
    fileAnnotations = await uploadFiles({
      files: options.files ?? [],
      graphAccessToken: options.graphAccessToken,
      driveBaseUrl: options.driveBaseUrl,
      signal: phaseController.signal,
      scope,
      onSkipped: (reason) => {
        log(t("log.fileSkipped", reason));
        callbacks.onFileSkipped?.(reason);
      },
    });
  } catch (error) {
    rejectSettled(error instanceof Error ? error : new Error(String(error)));
    resolveTeardownOnce("upload phase threw before the socket existed");
    return settledPromise;
  } finally {
    // The upload phase is over; the caller's signal no longer needs to
    // drive the phase controller (runTurn wires its own abort listener).
    signal.removeEventListener("abort", onCallerAbort);
  }
  if (signal.aborted || hardCancelRequested) {
    // Cancelled (or hard-cancelled) before the socket existed: nothing
    // upstream to tear down, so teardown resolves immediately.
    const error = new CopilotClientError("__CANCELLED__");
    rejectSettled(error);
    resolveTeardownOnce("cancelled before the socket existed");
    return settledPromise;
  }
  const annotations = [...imageAnnotations, ...fileAnnotations];

  const summary = new TurnSummary();
  summary.scenario = scenario.scenario;

  let ws: WebSocket;
  try {
    ws = new WebSocket(url, {
      headers: {
        Origin: profile.origin,
        "User-Agent": profile.userAgent,
        "X-RoutingParameter-SessionKey": sessionKey,
      },
      // Sydney refuses connections without a browser-like handshake; ws lets
      // us set the headers Node's native WebSocket cannot.
      followRedirects: true,
    });
  } catch (error) {
    // The socket never existed: nothing upstream to tear down.
    rejectSettled(error);
    resolveTeardownOnce("the WebSocket constructor threw");
    return settledPromise;
  }
  // Round-11 C1: a socket close ALONE never resolves `teardown`. Attached
  // here, before the runner's own handlers, so no exit path can leave it
  // pending. It resolves only when the server's final completion frame
  // already ended the turn (normal completion followed by close) or when no
  // chat invocation ever left on this transport (nothing upstream exists).
  // Any other close - a local close/terminate without a correlated stop-ack
  // (including the close that follows a hardCancel), or a bare remote close
  // with no final completion frame - leaves the upstream operation
  // unconfirmed, so teardown REJECTS. Once teardown has been decided (ack,
  // watchdog rejection, error stop-completion) this is a no-op: the earlier
  // decision is authoritative.
  ws.once("close", () => {
    if (confirmedErrorEnd) {
      resolveTeardownOnce("failed invocation completed and socket closed");
    } else if (normalCompletion) {
      resolveTeardownOnce("normal completion followed by socket close");
    } else if (!invocationSent) {
      resolveTeardownOnce("socket closed before any chat invocation was sent");
    } else {
      rejectTeardownOnce(
        new CopilotUnconfirmedTeardownError(
          "socket close without a correlated stop-ack or a final completion frame",
        ),
        "socket close without confirmation",
      );
    }
  });
  debug(scope, "WebSocket created, upgrading", () => ({
    url: redactUrl(url),
    requestHeaders: {
      Origin: profile.origin,
      "User-Agent": profile.userAgent,
      "X-RoutingParameter-SessionKey": sessionKey,
    },
    followRedirects: true,
  }));

  /** Every frame that leaves goes through here, so the trace shows exactly what was sent. */
  const send = (data: string, label: string, show = true) => {
    debug(
      scope,
      `→ ${label} (${data.length} chars) ${since()}`,
      show ? data.replaceAll(RS, "␞") : undefined,
    );
    ws.send(data);
  };

  let settled = false;
  let idleTimer: NodeJS.Timeout | undefined;
  let handshakeDone = false;
  /** The transaction reached a terminal frame or explicit refusal: nothing left to stop. */
  let serverEnded = false;
  /** We sent the stop frame and are waiting for the server's ack to close. */
  let stopSent = false;
  let stopTimer: NodeJS.Timeout | undefined;

  // Streaming reassembly. BizChat can split ONE answer across several bot
  // "messages" — observed: the prose before a tool-call marker and the
  // marker itself arrive as two separate message objects, each with its
  // own messageId — and mixes two delivery styles per message:
  //   - `writeAtCursor` deltas: always incremental, carry no messageId of
  //     their own — they extend whichever message was introduced most
  //     recently.
  //   - `messages` snapshots: report one message's FULL text so far, keyed
  //     by messageId — diffed against what we've already shown for THAT
  //     message so a re-snapshot of already-delta-streamed content doesn't
  //     double-emit.
  // Tracking this with a single turn-wide "have we seen a delta yet?" flag
  // (the old approach) silently drops the first snapshot chunk of every
  // message AFTER the first one — exactly the bug that truncated
  // `<m365_tool_call>` down to `365_tool_call>` when Claude split its
  // answer into two messages, leaking the tool call as visible text
  // instead of executing it. Track per messageId instead.
  const knownMessageText = new Map<string, string>();
  const NO_MESSAGE_ID = "__default__";
  let currentMessageId = NO_MESSAGE_ID;
  let sawMessageSnapshot = false;
  let totalEmittedChars = 0;
  // All text emitted so far, concatenated — used to detect when a new
  // messageId carries text that was already shown under another id (#53).
  let allEmittedText = "";

  let repetitionGuard = new RunawayRepetitionGuard();

  const runTurn = (resolve: () => void, reject: (error: unknown) => void): void => {
    /**
     * `stopServer`: the turn ends on our side while the server may still be
     * generating (cancel, timeout, runaway, a tool call that is complete) — tell
     * it to stop, the way the web app's Stop button does, and close on its ack.
     * A turn the server finished itself just closes.
     */
    const cleanup = (stopServer: boolean) => {
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(turnTimer);
      signal.removeEventListener("abort", onAbort);
      options.stopSignal?.removeEventListener("abort", onStop);
      // A hard cancel owns the socket from here: no stop frame, no graceful
      // close. hardCancelTransport terminates it.
      if (hardCancelRequested) return;
      try {
        if (awaitingErrorEnd || awaitingNormalEnd) {
          // Keep reading for the correlated completion. A timeout can only
          // terminate the socket, never certify an upstream teardown.
          stopTimer = setTimeout(() => ws.terminate(), 1000);
          return;
        }
        if (stopServer && handshakeDone && !serverEnded && ws.readyState === WebSocket.OPEN) {
          stopSent = true;
          send(STOP_FRAME, "stop");
          log(t("log.stopSent"));
          stopTimer = setTimeout(() => {
            // The grace deadline, fail-closed: unless the socket is already
            // confirmed closed, `teardown` REJECTS (the upstream operation
            // may still be alive) and the socket is FORCE-closed: terminate,
            // not close, so it actually dies even when the server ignores the
            // closing handshake. The close event that follows must not
            // retroactively resolve teardown: the rejection is authoritative
            // (resolveTeardownOnce is a no-op once decided).
            if (ws.readyState === WebSocket.CLOSED) return;
            rejectTeardownOnce(
              new CopilotTeardownTimeoutError(stopGraceMs),
              `stop grace expired with the socket still open (readyState ${ws.readyState})`,
            );
            try {
              ws.terminate();
            } catch {
              /* ignore */
            }
          }, stopGraceMs);
          return;
        }
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        /* ignore */
      }
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      if (error.message !== "__CANCELLED__") log(t("log.turnFailed", error.message));
      else log(t("log.turnCancelled"));
      debug(
        scope,
        `turn ended: ${error.message === "__CANCELLED__" ? "cancelled" : "failed"} ${since()}`,
        () => ({
          error: error.message === "__CANCELLED__" ? "cancelled by the caller" : error,
          kind: error.constructor.name,
          framesReceived: framesIn,
          charsReceived: charsIn,
          charsEmitted: totalEmittedChars,
          wsReadyState: ws.readyState,
        }),
      );
      if (error instanceof CopilotAuthError && error.statusCode === 401)
        tokenRejectedListener?.(profile.accessToken);
      if (error instanceof CopilotModelUnavailableError)
        modelOutcomeListener?.(error.tone, false, error.serverReply, undefined, profile);
      if (error instanceof CopilotQuotaExhaustedError && error.tone) {
        modelOutcomeListener?.(
          error.tone,
          false,
          error.serverMessage || error.message,
          error.resetsAt,
          profile,
        );
      }
      if (error instanceof CopilotThrottledError) {
        log(t("log.throttled", error.errorCode, formatMoment(error.until)));
        noteThrottled(Date.now(), profile);
      }
      summary.chars = totalEmittedChars;
      try { callbacks.onQuotaObservation?.(summary.quotaObservation()); } catch { /* telemetry must not change turn outcome */ }
      debug(scope, `turn summary: ${summary.line()}`, () => summary.toJSON());
      cleanup(!serverEnded);
      // Round-11 C1: no chat invocation ever left on this transport, so no
      // upstream operation exists to confirm. Resolve teardown now instead
      // of waiting for a close event that may never come (a refused
      // WebSocket upgrade emits none).
      if (!invocationSent)
        resolveTeardownOnce("failed before any chat invocation was sent");
      reject(error);
    };

    /**
     * The service turned the turn down. With a model forced and nothing shown
     * yet, that is the model not being available for this account — unless
     * the reason is plainly transient (throttling, capacity).
     */
    const rejected = (error: CopilotClientError, reason: string) => {
      // A completion or close frame whose error says the account is throttled.
      if (/^throttled\b/i.test(reason)) {
        fail(new CopilotThrottledError("Throttled", reason, Date.now() + THROTTLE_HOLD_MS));
        return;
      }
      debug(scope, "the service turned the turn down", () => ({
        reason,
        forcedTone: tone,
        charsEmittedSoFar: totalEmittedChars,
        looksTransient: TRANSIENT_REJECTION.test(reason),
      }));
      if (tone && totalEmittedChars === 0 && !TRANSIENT_REJECTION.test(reason)) {
        fail(new CopilotModelUnavailableError(tone, reason));
      } else {
        fail(error);
      }
    };

    // Hard ceiling, started once and never reset — catches a turn that
    // keeps receiving *something* (so IDLE_TIMEOUT_MS never fires) without
    // ever actually finishing.
    const turnTimer = setTimeout(() => {
      debug(scope, `turn timer fired (${MAX_TURN_MS} ms ceiling)`);
      fail(new CopilotClientError(t("client.error.turnTimeout")));
    }, MAX_TURN_MS);

    /** Every character the model emits passes through here — the one place
     * that can detect it's stuck in a degenerate repetition loop instead of
     * making real progress, regardless of whether that garbage would later
     * be recognized as prose or as part of a tool call. */
    const emit = (text: string, revision = false) => {
      // The turn already ended (stopped early, or failed) while this frame
      // was being read: nothing more reaches the caller.
      if (settled) return;
      const snapshot = callbacks.onTextSnapshot
        ? [...knownMessageText.values()].join("")
        : undefined;
      // A replacement is not an appended chunk; don't feed obsolete text
      // twice into the degenerate repetition detector.
      if (snapshot !== undefined && revision) repetitionGuard = new RunawayRepetitionGuard();
      if (repetitionGuard.push(snapshot !== undefined && revision ? snapshot : text)) {
        fail(new CopilotClientError(t("client.error.repetition")));
        return;
      }
      firstTextAt ??= Date.now();
      summary.noteText(text.length);
      if (snapshot !== undefined) callbacks.onTextSnapshot!(snapshot);
      else {
        allEmittedText += text;
        callbacks.onText(text);
      }
    };

    /** `early`: the caller ended the turn (stopSignal) — the server is told to stop. */
    const succeed = (early = false) => {
      if (settled) return;
      settled = true;
      log(t("log.turnCompleted", totalEmittedChars));
      debug(scope, `turn ended: completed ${since()}`, () => ({
        framesReceived: framesIn,
        charsReceived: charsIn,
        charsEmitted: totalEmittedChars,
        timeToFirstTextMs: firstTextAt === undefined ? null : firstTextAt - startedAt,
        messages: knownMessageText.size,
      }));
      if (totalEmittedChars === 0) log(t("log.turnEmpty"));
      else {
        if (tone) modelOutcomeListener?.(tone, true, undefined, undefined, profile);
        // An answer: whatever throttle there was has lifted.
        noteServed(profile);
      }
      summary.chars = totalEmittedChars;
      try { callbacks.onQuotaObservation?.(summary.quotaObservation()); } catch { /* telemetry must not change turn outcome */ }
      debug(scope, `turn summary: ${summary.line()}`, () => summary.toJSON());
      cleanup(early);
      callbacks.onDone?.();
      resolve();
    };

    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        debug(scope, `idle timer fired (no frame for ${IDLE_TIMEOUT_MS} ms)`);
        fail(new CopilotClientError(t("client.error.idle")));
      }, IDLE_TIMEOUT_MS);
    };

    const onAbort = () => {
      debug(scope, `abort signal received ${since()}`);
      fail(new CopilotClientError("__CANCELLED__"));
    };
    const onStop = () => {
      if (settled) return;
      debug(scope, `the caller ended the turn early (its tool call is complete) ${since()}`);
      log(t("log.turnStoppedEarly", totalEmittedChars));
      succeed(true);
    };
    // Round-10 C3, round-11 C3: the transport half of hardCancel, wired now
    // that the socket and the runner's settle functions exist. fail() runs
    // first so the runner settles as cancelled; cleanup sees
    // hardCancelRequested and leaves the socket alone, then terminate()
    // kills it outright (no stop frame, no graceful close handshake to
    // ignore). Round-11: the terminate happens in every state but CLOSED,
    // including CLOSING, so a hardCancel during a close handshake or the
    // stop-grace wait kills the transport immediately instead of waiting
    // out a handshake the server may ignore.
    hardCancelTransport = () => {
      if (stopTimer) {
        clearTimeout(stopTimer);
        stopTimer = undefined;
      }
      if (!settled) fail(new CopilotClientError("__CANCELLED__"));
      try {
        if (ws.readyState !== WebSocket.CLOSED) {
          debug(
            scope,
            `hardCancel: terminating the socket (readyState ${ws.readyState}) ${since()}`,
          );
          ws.terminate();
        }
      } catch {
        /* ignore */
      }
    };
    // A hardCancel requested before this transport was wired (during the
    // uploads) is honored the moment the transport exists.
    if (hardCancelRequested) hardCancelTransport();
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    if (options.stopSignal?.aborted) {
      onStop();
      return;
    }
    options.stopSignal?.addEventListener("abort", onStop, { once: true });

    const handshakeTimer = setTimeout(() => {
      debug(scope, `handshake timer fired (no ack within ${HANDSHAKE_TIMEOUT_MS} ms)`);
      fail(new CopilotClientError(t("client.error.handshake")));
    }, HANDSHAKE_TIMEOUT_MS);

    ws.on("open", () => {
      log(t("log.wsOpen"));
      debug(scope, `← socket open ${since()}`);
      // SignalR JSON handshake.
      send(JSON.stringify({ protocol: "json", version: 1 }) + RS, "SignalR handshake");
    });

    ws.on("upgrade", (res) => {
      debug(
        scope,
        `← upgrade ${res.statusCode ?? "?"} ${res.statusMessage ?? ""}`.trimEnd() + ` ${since()}`,
        () => ({
          headers: res.headers,
        }),
      );
    });
    ws.on("ping", (data: Buffer) => debug(scope, `← ws ping (${data.length} bytes) ${since()}`));
    ws.on("pong", (data: Buffer) => debug(scope, `← ws pong (${data.length} bytes) ${since()}`));

    ws.on("unexpected-response", (_req, res) => {
      clearTimeout(handshakeTimer);
      const status = res.statusCode ?? 0;
      const statusMessage = res.statusMessage ?? "";
      log(t("log.unexpectedResponse", `${status} ${statusMessage}`.trimEnd()));
      debug(
        scope,
        `← upgrade refused: ${status} ${statusMessage}`.trimEnd() + ` ${since()}`,
        () => ({
          headers: res.headers,
        }),
      );

      // Azure AD / Substrate usually explain a 401/403 in a `WWW-Authenticate`
      // header and a JSON body (`error`, `error_description`, correlation id).
      // Log both — this is the difference between "recaptura y ya" and an
      // actual root cause (wrong audience, Conditional Access, expired token).
      for (const h of [
        "www-authenticate",
        "x-ms-diagnostics",
        "x-ms-request-id",
        "client-request-id",
      ]) {
        const v = res.headers[h];
        if (v) log(t("log.header", h, String(v)));
      }

      const bodyChunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => bodyChunks.push(chunk));
      res.on("end", () => {
        const body = Buffer.concat(bodyChunks).toString("utf8").trim();
        if (body) log(t("log.body", truncate(body, 500)));
        debug(scope, `← upgrade refused: body (${body.length} chars)`, body);
        // A non-101 upgrade response means the socket will never open, so fail
        // now with an accurate message instead of waiting out the generic
        // handshake timeout — that 15 s stall misled users into thinking the
        // connection stalled when the token was actually rejected outright.
        fail(describeUpgradeFailure(status, statusMessage, profile.accessToken));
      });
    });

    ws.on("error", (err: Error) => {
      debug(scope, `socket error ${since()}`, err);
      clearTimeout(handshakeTimer);
      fail(new CopilotClientError(t("client.error.connection", err.message)));
    });

    ws.on("close", (code: number, reason: Buffer) => {
      clearTimeout(handshakeTimer);
      if (stopTimer) clearTimeout(stopTimer);
      log(t("log.wsClosed", code, reason?.length ? `, ${reason.toString()}` : ""));
      debug(
        scope,
        `← socket closed: code ${code}${reason?.length ? `, reason "${reason.toString()}"` : ""} ${since()}`,
        () => ({
          settledBeforeClose: settled,
          framesReceived: framesIn,
          charsEmitted: totalEmittedChars,
        }),
      );
      if (!settled) {
        // A clean close after we have some text is a normal end for a few
        // rings; treat any accumulated content as a completed turn.
        if (totalEmittedChars > 0) succeed();
        else fail(new CopilotClientError(t("client.error.closed")));
      }
    });

    ws.on("message", (raw: WebSocket.RawData) => {
      const text = raw.toString();
      for (const chunk of text.split(RS)) {
        if (!chunk) continue;
        framesIn++;
        charsIn += chunk.length;
        let frame: Record<string, unknown>;
        try {
          frame = JSON.parse(chunk) as Record<string, unknown>;
        } catch {
          log(`<< (no-JSON) ${truncate(chunk, 300)}`);
          debug(scope, `← frame #${framesIn} NOT JSON (${chunk.length} chars) ${since()}`, chunk);
          continue;
        }
        debug(
          scope,
          `← frame #${framesIn} ${describeFrame(frame)} (${chunk.length} chars) ${since()}`,
          chunk,
        );
        // StreamItems are not terminal merely because they are type 2.
        // Ignore explicitly foreign stream frames before they can emit text,
        // affect quota observations or terminate this invocation.
        if (handshakeDone && (frame.type === 2 || (frame.type === 1 && frame.invocationId !== undefined)) &&
            frame.invocationId !== invocationId) continue;
        if (handshakeDone && frame.type === 3 && frame.invocationId === invocationId) serverEnded = true;

        // Our side already ended the turn. After a stop, only the completion
        // of OUR stop invocation is the ack (round-10 C2): a stale or foreign
        // completion (another invocationId, e.g. the chat turn's own) must
        // not confirm teardown. Round-11 C2: an error-bearing completion of
        // our stop invocation is not an ack either - the stop was refused or
        // failed, so the upstream operation may still be running and
        // teardown REJECTS as unconfirmed. Round-12 C1: the error check is
        // FIELD PRESENCE ("error" in frame), not truthiness - a completion
        // carrying ANY error field, even a falsy one (null, "", 0, {}),
        // rejects teardown. Round-12 C2: the correlation is exact - the
        // frame must carry the stop invocation's own id, which is distinct
        // from the chat invocation's id, so a completion for the CHAT
        // invocation can never be mistaken for a stop-ack.
        // Round-13 C1 (wire evidence): two live captures of the real BizChat
        // stop-ack (one per cancel path, stopSignal and caller signal) both
        // arrived as
        //   {"type":3,"invocationId":"1","result":{"conversationId":"<uuid>",
        //     "result":{"value":"Success","message":"Stop requested. StopReason:
        //     ClientRequested","serviceVersion":"1.0.03640.75410"}}}
        // with NO "error" field at all, so presence-based rejection cannot
        // break a legitimate ack. The captured success value "Success" is
        // also the evidence-backed discriminator for a failure ack that
        // arrives WITHOUT an error field: an explicit non-"Success" result
        // value rejects teardown too (the same convention handleFrame
        // already applies to the chat result channel).
        if (settled) {
          if (awaitingNormalEnd && frame.type === 3 && frame.invocationId === invocationId) {
            awaitingNormalEnd = false;
            normalCompletion = !("error" in frame);
            ws.close();
          }
          if (awaitingErrorEnd && frame.type === 3 && frame.invocationId === invocationId) {
            awaitingErrorEnd = false;
            confirmedErrorEnd = !("error" in frame) && !("result" in frame);
            ws.close();
          }
          if (stopSent && frame.type === 3) {
            if (
              frame.invocationId === STOP_INVOCATION_ID &&
              frame.invocationId !== invocationId
            ) {
              const stopResultValue = stopCompletionResultValue(frame);
              if ("error" in frame) {
                rejectTeardownOnce(
                  new CopilotUnconfirmedTeardownError(
                    `the stop invocation completed with an error field present: ${describeErrorField(frame.error)}`,
                  ),
                  "error-bearing stop completion",
                );
              } else if (
                typeof stopResultValue === "string" &&
                stopResultValue !== "Success"
              ) {
                // The captured success ack reports result.result.value
                // "Success"; an explicit different value is affirmative
                // evidence the stop did not succeed, so fail closed.
                rejectTeardownOnce(
                  new CopilotUnconfirmedTeardownError(
                    `the stop invocation completed with result value ${describeErrorField(stopResultValue)} instead of "Success"`,
                  ),
                  "non-success stop completion",
                );
              } else {
                // The server's completion for our stop invocation is its
                // ack: the upstream operation is confirmed dead. `teardown`
                // resolves on the ack itself, without waiting for the socket
                // close.
                resolveTeardownOnce("stop ack received");
              }
              // Reap the transport either way; the stop-grace watchdog
              // remains as the backstop that force-terminates it.
              ws.close();
            } else {
              debug(
                scope,
                `teardown: ignoring a non-correlated completion after stop (invocationId ${String(frame.invocationId)}) ${since()}`,
              );
            }
          }
          continue;
        }

        // First non-empty frame after our handshake send is the server's
        // handshake ack: `{}` (or `{ error }`).
        if (!handshakeDone) {
          handshakeDone = true;
          clearTimeout(handshakeTimer);
          log(`<< handshake ack: ${truncate(chunk, 300)}`);
          if (frame.error) {
            fail(new CopilotClientError(t("client.error.handshakeRejected", String(frame.error))));
            return;
          }
          log(t("log.sendingInvocation"));
          // Round-11 C1: from this point on an upstream operation may exist,
          // so a bare socket close can no longer confirm teardown.
          invocationSent = true;
          // Round-13 C2: the seam fires here, at the exact point the
          // invocation leaves, before sendInvocation can throw.
          try {
            options.onInvocationSent?.();
          } catch (error) {
            debug(
              "ws",
              `onInvocationSent callback threw: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          sendInvocation(
            send,
            profile,
            prompt,
            wireTone,
            invocationType,
            invocationId,
            conversationId,
            sessionKey,
            requestId,
            log,
            mode,
            scope,
            annotations,
            isStartOfSession,
          );
          bumpIdle();
          // The `{}` ack frame carries no chat data; done with it.
          continue;
        }

        log(`<< ${truncate(chunk)}`);
        bumpIdle();
        handleFrame(frame, invocationId, mode, {
          emitText: (text, isDelta, messageId) => {
            if (isDelta) {
              // writeAtCursor: always incremental; extends whatever
              // message was introduced most recently.
              const known = knownMessageText.get(currentMessageId) ?? "";
              knownMessageText.set(currentMessageId, known + text);
              totalEmittedChars += text.length;
              if (text) emit(text);
              return;
            }

            const id = messageId ?? NO_MESSAGE_ID;
            // Deltas can arrive before any message ID. The first identified
            // snapshot binds that provisional message rather than appending a
            // second copy. An actual anonymous full snapshot is not inferred
            // to be the same message.
            if (callbacks.onTextSnapshot && !sawMessageSnapshot &&
                id !== NO_MESSAGE_ID && knownMessageText.has(NO_MESSAGE_ID)) {
              knownMessageText.set(id, knownMessageText.get(NO_MESSAGE_ID)!);
              knownMessageText.delete(NO_MESSAGE_ID);
            }
            sawMessageSnapshot = true;
            currentMessageId = id;
            const known = knownMessageText.get(id);
            if (known === undefined) {
              // First time we see THIS message: it's new (even if other
              // messages earlier in the turn already streamed via
              // deltas) — emit its text in full, not just a suffix.
              // Guard: if the text was already emitted under a previous
              // messageId (BizChat sometimes resends the same content
              // with a different id), skip the duplicate portion (#53).
              const duplicate =
                !callbacks.onTextSnapshot && text && allEmittedText.length > 0 && allEmittedText.endsWith(text);
              knownMessageText.set(id, text);
              if (!duplicate) {
                totalEmittedChars += text.length;
                if (text) emit(text);
              }
              return;
            }
            if (text.startsWith(known)) {
              const add = text.slice(known.length);
              knownMessageText.set(id, text);
              totalEmittedChars += add.length;
              if (add) emit(add);
            } else {
              // An edit replaces this message, not the entire turn.
              // Snapshot consumers can replace provisional content; legacy
              // append-only clients retain their original behavior.
              knownMessageText.set(id, text);
              totalEmittedChars += text.length;
              emit(text, true);
            }
          },
          // Answer completion and upstream teardown are separate. A bare
          // Close or no-id completion may deliver accumulated text, but
          // only exact terminal correlation confirms teardown.
          onComplete: (confirmed, waitForCompletion = false) => {
            normalCompletion = confirmed;
            serverEnded = confirmed;
            awaitingNormalEnd = waitForCompletion;
            succeed();
          },
          onEarlyComplete: () => succeed(true),
          onError: fail,
          onRejected: rejected,
          onServiceResult: (result) => {
            const known = serviceResultError(result, tone, Date.now(), selector?.paid ?? false);
            if (known) {
              if (known instanceof CopilotLicenseError && result.value === "ForbiddenRequest" &&
                  frame.type === 2 && frame.invocationId === invocationId && invocationSent && !stopSent) {
                awaitingErrorEnd = true;
              }
              debug(scope, `the service did not run the turn: ${known.constructor.name}`, result);
              fail(known);
              return;
            }
            if (result.value === "InternalError" && frame.type === 2 &&
                frame.invocationId === invocationId && invocationSent && !stopSent) {
              awaitingErrorEnd = true;
              fail(new CopilotInternalResultError("Copilot returned InternalError for this turn"));
              return;
            }
            const reply = `${result.value}${result.message ? `: ${result.message}` : ""}`;
            rejected(new CopilotClientError(t("client.error.rejected") + serverSaid(reply)), reply);
          },
          onDisengaged: () => {
            // A Disengaged StreamItem is a refusal, not a completion. The
            // observed wire sequence is type 2 with the chat invocation ID,
            // then an empty, correlated type 3 frame. Keep the socket alive
            // for that terminal evidence just as for InternalError; never
            // treat a refusal, foreign ID, timeout or bare close as teardown.
            if (frame.type === 2 && frame.invocationId === invocationId && invocationSent && !stopSent) {
              awaitingErrorEnd = true;
            }
            serverEnded = true;
            log(t("log.disengaged"));
            fail(new CopilotDisengagedError());
          },
          onCannedReply: (text, messageId, emitText) => {
            // The service's own canned reply instead of the forced
            // model: that model did not run. With Auto, or after real
            // text, it is just part of the answer.
            debug(scope, "canned reply from the service (contentOrigin=BotConnection)", () => ({
              text,
              forcedTone: tone,
              treatedAsModelUnavailable: Boolean(tone) && totalEmittedChars === 0,
            }));
            if (tone && totalEmittedChars === 0 && PRIORITY_ACCESS_TEXT.test(text)) {
              // The priority-access refusal, when the result did not say OutOfCredits.
              const window = quotaWindowOf(text);
              fail(new CopilotQuotaExhaustedError(tone, text, window, quotaResetAt(window)));
            } else if (tone && totalEmittedChars === 0 && LICENCE_TEXT.test(text)) {
              // No licence for what the turn asked: the paid model, or the account.
              fail(
                selector?.paid
                  ? new CopilotPremiumRequiredError(tone, text)
                  : new CopilotLicenseError("InvalidCopilotLicense", text),
              );
            } else if (tone && totalEmittedChars === 0)
              fail(new CopilotModelUnavailableError(tone, text));
            else emitText(text, false, messageId);
          },
          respondPing: () => send(JSON.stringify({ type: 6 }) + RS, "SignalR ping reply"),
          onSources: (sources) => callbacks.onSources?.(sources),
          observe: (payload) => summary.observe(payload),
          onProgress: (message) => {
            const detail = remoteWorkOf(message);
            if (detail === null) return;
            summary.remoteWork.push(detail);
            log(t("log.remoteWork", detail));
            debug(scope, `the model is working in M365's own cloud sandbox: ${detail}`, message);
            callbacks.onRemoteWork?.(detail);
          },
        });
      }
    });
  };

  try {
    runTurn(resolveSettled, rejectSettled);
  } catch (error) {
    // Defensive: the runner body only defines handlers and timers, so this is
    // not expected. Reject the runner and close the socket; the close listener
    // above settles `teardown`.
    rejectSettled(error instanceof Error ? error : new Error(String(error)));
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }
  return settledPromise;
}

interface FrameHandlers {
  /** `messageId` is present only for snapshot text (`isDelta === false`); deltas carry none. */
  emitText: (text: string, isDelta: boolean, messageId?: string) => void;
  onComplete: (confirmed: boolean, waitForCompletion?: boolean) => void;
  onEarlyComplete: () => void;
  onError: (error: Error) => void;
  /** The service turned the turn down; `reason` is its own words. */
  onRejected: (error: CopilotClientError, reason: string) => void;
  /** The final item's `result` was not a success. */
  onServiceResult: (result: ServiceResult) => void;
  /** The safety filter declined to answer (`messageType: "Disengaged"`). */
  onDisengaged: () => void;
  /** A reply written by the service itself (`contentOrigin: "BotConnection"`), not by the model. */
  onCannedReply: (
    text: string,
    messageId: string | undefined,
    emitText: FrameHandlers["emitText"],
  ) => void;
  respondPing: () => void;
  onSources: (sources: readonly WebSource[]) => void;
  /** Every payload, for the turn's summary (scores, metering, result). */
  observe: (payload: Record<string, unknown>) => void;
  /** A bot `Progress` message (its own sandbox work shows up here). */
  onProgress: (message: Record<string, unknown>) => void;
}

const FRAME_TYPES: Record<number, string> = {
  1: "Invocation",
  2: "StreamItem",
  3: "Completion",
  4: "StreamInvocation",
  5: "CancelInvocation",
  6: "Ping",
  7: "Close",
};

/** One line saying what a SignalR frame is and carries, to head its dump in the deep trace. */
function describeFrame(frame: Record<string, unknown>): string {
  const parts = [
    typeof frame.type === "number"
      ? (FRAME_TYPES[frame.type] ?? `type ${frame.type}`)
      : "handshake",
  ];
  if (typeof frame.target === "string") parts.push(`target=${frame.target}`);
  if (frame.error) parts.push("ERROR");
  const args = Array.isArray(frame.arguments)
    ? (frame.arguments as unknown[])
    : frame.item !== undefined
      ? [frame.item]
      : [];
  for (const arg of args) {
    if (!arg || typeof arg !== "object") continue;
    const payload = arg as Record<string, unknown>;
    if (typeof payload.writeAtCursor === "string")
      parts.push(`delta ${payload.writeAtCursor.length} chars`);
    if (Array.isArray(payload.messages)) {
      for (const message of payload.messages) {
        if (!message || typeof message !== "object") continue;
        const m = message as Record<string, unknown>;
        const size = typeof m.text === "string" ? ` ${m.text.length} chars` : "";
        parts.push(`message(${String(m.author ?? "?")}/${String(m.messageType ?? "text")}${size})`);
      }
    }
    const result = payload.result as { value?: unknown } | undefined;
    if (result && typeof result.value === "string") parts.push(`result=${result.value}`);
  }
  return parts.join(" ");
}

/**
 * Render a completion frame's `error` field value (or a stop completion's
 * result value) for a diagnostic message.
 * Round-12 C1: the stop-ack predicate rejects on the field's PRESENCE, so
 * even a falsy value (null, "", 0, {}) must read clearly in the reason.
 */
function describeErrorField(value: unknown): string {
  if (typeof value === "string") return value === "" ? "(empty string)" : value;
  if (value === undefined) return "(undefined)";
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * The result value a stop completion carries, at the path the real wire ack
 * uses (round-13 C1 capture): `frame.result.result.value`. Undefined when
 * the frame carries no result object, so its absence never decides the
 * predicate on its own.
 */
function stopCompletionResultValue(frame: Record<string, unknown>): unknown {
  const result = frame.result;
  if (!result || typeof result !== "object") return undefined;
  const inner = (result as Record<string, unknown>).result;
  if (!inner || typeof inner !== "object") return undefined;
  return (inner as Record<string, unknown>).value;
}

function handleFrame(
  frame: Record<string, unknown>,
  invocationId: string,
  mode: TurnMode,
  h: FrameHandlers,
): void {
  const type = frame.type;

  // Keepalive.
  if (type === 6) {
    h.respondPing();
    return;
  }
  // Close frame.
  if (type === 7) {
    if ("error" in frame) h.onRejected(new CopilotClientError(String(frame.error)), String(frame.error));
    else h.onComplete(false);
    return;
  }
  // Completion of our StreamInvocation.
  if (type === 3) {
    if (frame.invocationId === invocationId || frame.invocationId === undefined) {
      if ("error" in frame)
        h.onRejected(new CopilotClientError(String(frame.error)), String(frame.error));
      else h.onComplete(frame.invocationId === invocationId);
    }
    return;
  }

  // Streaming payload: types 1 (Invocation "update") and 2 (StreamItem).
  const args = Array.isArray(frame.arguments)
    ? (frame.arguments as unknown[])
    : frame.item !== undefined
      ? [frame.item]
      : [];

  for (const arg of args) {
    if (!arg || typeof arg !== "object") continue;
    const payload = arg as Record<string, unknown>;
    h.observe(payload);

    // StreamInvocation result channel (type 2 item): `{ result: { value } }`.
    // Any non-success value means the service rejected/failed the request —
    // surface it instead of silently completing with no text.
    const result = payload.result as
      | { value?: unknown; errorCode?: unknown; message?: unknown }
      | undefined;
    if (result && typeof result.value === "string" && result.value !== "Success") {
      h.onServiceResult({
        value: result.value,
        ...(typeof result.errorCode === "string" && result.errorCode
          ? { errorCode: result.errorCode }
          : {}),
        ...(typeof result.message === "string" && result.message
          ? { message: result.message }
          : {}),
      });
      return;
    }

    // Incremental delta.
    if (typeof payload.writeAtCursor === "string") {
      h.emitText(payload.writeAtCursor, true);
    }

    // Full message snapshots.
    const messages = payload.messages;
    if (Array.isArray(messages)) {
      for (const m of messages) {
        const outcome = consumeBotMessage(m, mode, h);
        if (outcome === "end") {
          // The connection-scoped update can mark the answer complete but
          // cannot certify teardown without the chat invocation ID.
          const correlated = frame.invocationId === invocationId;
          h.onComplete(correlated, !correlated);
          return;
        }
        if (outcome === "early") {
          h.onEarlyComplete();
          return;
        }
        if (outcome === "filtered") {
          h.onDisengaged();
          return;
        }
      }
    }
  }
}

/** Returns 'text' when it emitted content, 'end'/'filtered' when the turn ends. */
function consumeBotMessage(
  m: unknown,
  mode: TurnMode,
  h: FrameHandlers,
): "text" | "end" | "early" | "filtered" | "skip" {
  if (!m || typeof m !== "object") return "skip";
  const msg = m as Record<string, unknown>;
  if (msg.author !== "bot") return "skip";

  const messageType = msg.messageType;

  // Content-filter / declined engagement.
  if (messageType === "Disengaged") return "filtered";
  if (messageType === "Progress") {
    h.onProgress(msg);
    return "skip";
  }

  const sources = sourcesOf(msg);
  if (sources.length > 0) h.onSources(sources);

  // End marker. A web turn sends its search cards (`RenderCardRequest`)
  // while the answer is still coming, so there only EndOfRequest ends it.
  if (messageType === "EndOfRequest") return "end";
  if (messageType === "RenderCardRequest" && mode === "tools") return "early";

  // Control/meta frames (Progress, InternalSearchQuery, etc.) carry a
  // messageType and no user-facing prose — skip them.
  if (messageType !== undefined && messageType !== null) return "skip";

  if (typeof msg.text === "string" && (msg.text || typeof msg.messageId === "string")) {
    const messageId = typeof msg.messageId === "string" ? msg.messageId : undefined;
    if (msg.contentOrigin === "BotConnection" && msg.text) h.onCannedReply(msg.text, messageId, h.emitText);
    else h.emitText(msg.text, false, messageId);
    return "text";
  }
  return "skip";
}

/**
 * The pages a bot message cites: `sourceAttributions` (BizChat's own field),
 * with a title and a URL each.
 */
export function sourcesOf(message: Record<string, unknown>): WebSource[] {
  const list = message.sourceAttributions;
  if (!Array.isArray(list)) return [];
  const sources: WebSource[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const url = [record.seeMoreUrl, record.url, record.link].find(
      (value) => typeof value === "string" && /^https?:\/\//.test(value),
    );
    if (typeof url !== "string") continue;
    const title = [record.providerDisplayName, record.title, record.name].find(
      (value) => typeof value === "string" && value.trim(),
    );
    sources.push({ url, title: typeof title === "string" ? title.trim() : url });
  }
  return sources;
}

function sendInvocation(
  send: (data: string, label: string, show?: boolean) => void,
  profile: CopilotProfile,
  prompt: string,
  tone: string | null,
  invocationType: number,
  invocationId: string,
  conversationId: string,
  sessionKey: string,
  requestId: string,
  log: (message: string) => void,
  mode: TurnMode,
  scope: string,
  annotations: readonly Record<string, unknown>[],
  isStartOfSession = true,
): void {
  // A web turn replays the web app's own invocation when the browser side
  // captured one; with a token pasted by hand, the lean one plus web search.
  const args =
    mode === "web"
      ? buildWebInvocationArgs(
          profile.invocationTemplate ?? syntheticWebTemplate(),
          prompt,
          tone,
          conversationId,
          annotations,
          sessionKey,
          requestId,
        )
      : buildInvocationArgs(prompt, tone, conversationId, annotations);

  args.isStartOfSession = isStartOfSession;

  const chatFrame = {
    arguments: [args],
    invocationId,
    target: "chat",
    type: invocationType,
  };

  // Metrics frame — several rings silently produce no output without it.
  const now = new Date();
  const metricsFrame = {
    arguments: [
      {
        Timestamps: {
          ConnectionStart: now.toISOString(),
          ConnectionEstablished: now.toISOString(),
          UserInputStart: now.toISOString(),
          UserInputSubmit: now.toISOString(),
        },
      },
    ],
    target: "Metrics",
    type: 1,
  };

  // Full frame (untruncated) so the temp-file dump captures exactly what we
  // sent — invaluable when a tenant returns InvalidRequest.
  log(t("log.chatFrame", JSON.stringify(chatFrame)));
  // The chat frame is already logged whole just above; the trace only notes
  // that it left, and shows the metrics frame (which carries nothing private).
  debug(scope, "metrics frame", metricsFrame);
  send(
    JSON.stringify(chatFrame) + RS + JSON.stringify(metricsFrame) + RS,
    "chat invocation + metrics",
    false,
  );
}

/**
 * Build the `arguments[0]` object for the `chat` invocation. We deliberately
 * do NOT replay the browser's captured `invocationTemplate` here, even when
 * one was captured: it carries the real web app's `plugins` (e.g.
 * `BingWebSearch`), its full `optionsSets` and a production `tone` — with
 * those in place BizChat treats the turn as a real Copilot web session with
 * its own native tool/plugin access, and the model has no reason to obey our
 * injected `<m365_tool_call>` instructions (see toolProtocol.ts) since it
 * "already" has real tools. The lean default below is what that text-based
 * protocol was actually built and tested against, so we always start from it
 * — a captured profile only ever contributes the access token now.
 */
function buildInvocationArgs(
  prompt: string,
  tone: string | null,
  conversationId: string,
  annotations: readonly Record<string, unknown>[] = [],
): Record<string, unknown> {
  const base = defaultInvocationArgs();

  // Message text.
  const message = base.message as Record<string, unknown>;
  message.text = prompt;
  message.author = "user";
  if (annotations.length > 0) message.messageAnnotations = [...annotations];

  // Tone / model selection; defaultInvocationArgs() already set Auto.
  if (tone) base.tone = tone;

  // Fresh conversation each turn (see messages.ts for why). The id MUST match
  // the URL's `ConversationId` — a mismatch is rejected as InvalidRequest.
  base.conversationId = conversationId;
  base.isStartOfSession = true;

  return base;
}

/**
 * A web turn's `arguments[0]`: the M365 Copilot web app's own invocation (as
 * captured), with its plugins — web search — and options intact, but this
 * turn's text, a fresh conversation (no `previousMessages`), fresh request ids
 * and the extension's locale. `tone` is the model to use (null = Auto).
 */
export function buildWebInvocationArgs(
  template: Record<string, unknown>,
  prompt: string,
  tone: string | null,
  conversationId: string,
  annotations: readonly Record<string, unknown>[] = [],
  sessionKey?: string,
  requestId?: string,
): Record<string, unknown> {
  const args = JSON.parse(JSON.stringify(template)) as Record<string, unknown>;
  const captured =
    args.message && typeof args.message === "object"
      ? (args.message as Record<string, unknown>)
      : {};
  const message: Record<string, unknown> = {
    ...captured,
    author: "user",
    messageType: "Chat",
    text: prompt,
    locale: bizChatLocale(),
  };
  // The captured web app invocation carries ONE fresh request id per turn in
  // requestId, clientCorrelationId and message.requestId alike, and a
  // sessionId that is stable across the conversation's turns and matches the
  // connection's session id. A captured template's own values are stale (they
  // belong to the browser session the capture came from), so every id the
  // template carries is rebuilt here: the request id fresh per turn, the
  // session id from the conversation. Leaving the captured sessionId in place
  // made continued WEB: turns fail upstream (InvalidRequest / empty answer):
  // the payload's session id contradicted the connection's.
  const freshRequestId = requestId ?? randomUUID();
  for (const key of ["requestId", "messageId"]) {
    if (key in message) message[key] = key === "requestId" ? freshRequestId : randomUUID();
  }
  if ("timestamp" in message) message.timestamp = new Date().toISOString();
  // What the web page attached to ITS message (files, cards…) is not ours.
  for (const key of [
    "attachments",
    "contextualInfo",
    "adaptiveCards",
    "imageUrl",
    "originalImageUrl",
    "messageAnnotations",
  ]) {
    delete message[key];
  }
  if (annotations.length > 0) message.messageAnnotations = [...annotations];
  args.message = message;
  // `disconnectBehavior` is the web app's own resume contract ("continue":
  // keep generating server-side across a disconnect so the browser can resume
  // on its next socket). This client opens a FRESH socket per turn and closes
  // it when the answer completes, so replaying the captured value makes
  // upstream treat every continuation as a resume of the previous,
  // disconnected turn: continued WEB: turns were rejected with InvalidRequest
  // (surfaced as model_unavailable) or answered with empty content. The lean
  // and synthetic templates omit the key; drop the captured one the same way.
  for (const key of [
    "previousMessages",
    "conversationSignature",
    "gptId",
    "disconnectBehavior",
  ])
    delete args[key];
  if ("requestId" in args) args.requestId = freshRequestId;
  if ("clientCorrelationId" in args) args.clientCorrelationId = freshRequestId;
  if ("sessionId" in args && sessionKey) args.sessionId = sessionKey;
  if ("traceId" in args) args.traceId = randomUUID().replace(/-/g, "");
  // Auto is Auto here too: the captured template carries whichever model the
  // user last picked in the web app, not the one chosen in VS Code.
  args.tone = tone ?? AUTO_TONE;
  args.conversationId = conversationId;
  args.isStartOfSession = true;
  // So that a filtered web turn says so instead of arriving empty (see defaultInvocationArgs).
  if (Array.isArray(args.allowedMessageTypes) && !args.allowedMessageTypes.includes("Disengaged")) {
    args.allowedMessageTypes = [...(args.allowedMessageTypes as unknown[]), "Disengaged"];
  }
  return args;
}

/**
 * A web turn when the browser side captured no invocation (a token pasted by
 * hand): the lean one with the web app's search plugin, which is all web search
 * needs (cramt/m365-copilot-proxy, docs §4), and the message types its answer
 * comes with.
 */
export function syntheticWebTemplate(): Record<string, unknown> {
  const args = defaultInvocationArgs();
  args.plugins = [{ Id: "BingWebSearch", Source: "BuiltIn" }];
  const types = (args.allowedMessageTypes as string[]).filter((type) => type !== "EndOfRequest");
  args.allowedMessageTypes = [
    ...types,
    "InternalSearchQuery",
    "SearchQuery",
    "RenderCardRequest",
    "ReferencesListComplete",
    "EndOfRequest",
  ];
  return args;
}

function defaultInvocationArgs(): Record<string, unknown> {
  return {
    source: "officeweb",
    tone: AUTO_TONE,
    streamingMode: "ConciseWithPadding",
    isStartOfSession: true,
    // The server only sends the message types a client declares: without
    // `Disengaged` a filtered turn arrives as an empty one (cramt/m365-copilot-proxy).
    allowedMessageTypes: ["Chat", "Suggestion", "Progress", "Disengaged", "EndOfRequest"],
    clientInfo: { clientPlatform: "mcmcopilot-web", clientAppName: "Office" },
    message: { author: "user", messageType: "Chat", locale: bizChatLocale() },
  };
}

/**
 * `true` for a {@link CopilotClientError} worth retrying automatically: a
 * transient failure (rate limit, handshake/connection blip, a clean close
 * with no content) rather than something a retry can't fix. Deliberately NOT
 * pattern-matched against the exact message text (which drifts as the error
 * copy is tuned) — every non-auth, non-cancellation client error qualifies,
 * because the caller only retries when nothing has been shown to the user
 * yet, so a wasted retry costs latency, never a wrong/duplicate answer.
 */
export function isRetryableClientError(error: unknown): boolean {
  if (error instanceof CopilotInternalResultError) return false;
  if (error instanceof CopilotAuthError) return false; // same bad token would fail again
  if (error instanceof CopilotModelUnavailableError) return false; // same tone would fail again
  if (isAccountLevelError(error)) return false; // throttled, out of quota, no licence, filtered: the same again
  if (!(error instanceof CopilotClientError)) return false;
  if (error.message === "__CANCELLED__") return false;
  return true;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Wraps {@link streamCopilotTurn} with a single automatic retry for turns
 * that fail before emitting any text at all — nothing has reached the user
 * yet, so a retry is invisible except for latency. Once so much as one
 * character has streamed, a failure is surfaced as-is: silently restarting a
 * partially-shown answer would risk a duplicated/contradictory reply.
 *
 * The `onTurnHandle` option gives the consumer ONE handle for the whole
 * wrapper: `settled` is the wrapper's own outcome, and `teardown` resolves
 * only when EVERY attempt's teardown resolved under the round-11 contract
 * (a correlated stop-ack, a normal completion followed by close, or no
 * invocation ever sent) and rejects as soon as any attempt's teardown
 * rejects. `hardCancel` force-cancels every attempt's transport, ends the
 * retry backoff wait early, and blocks any further attempt from being
 * dispatched, including a retry that would start after the call.
 *
 * Round-12 C3, the retry gating contract: attempt N+1 is dispatched only
 * after attempt N's teardown has RESOLVED (and the backoff has elapsed).
 * While attempt N's teardown is still PENDING the wrapper waits - it never
 * dispatches the next attempt into an unconfirmed transport. If attempt N's
 * teardown REJECTS (the upstream operation is unconfirmed dead), the retry
 * is SKIPPED and the wrapper fails with attempt N's own error: upstream
 * idempotency of a repeated chat invocation on the same conversation is not
 * proven (a still-running upstream turn could interleave with or duplicate
 * the retry), so the wrapper fails closed instead of risking it. A wrapper
 * hardCancel or the caller's abort during the wait ends it early and no
 * retry is dispatched.
 *
 * Round-13 C2, the no-handle path: when an attempt fails without delivering
 * a handle, the wrapper does not assume the failure was pre-transport. The
 * onInvocationSent seam records whether a chat invocation actually left; if
 * one did, the retry is SKIPPED (fail closed) and the wrapper's teardown
 * REJECTS as unconfirmed, because no teardown promise exists to prove the
 * upstream operation dead. Only when no invocation ever left does the
 * no-handle path retry after the backoff.
 */
export async function streamCopilotTurnWithRetry(
  options: Parameters<typeof streamCopilotTurn>[0] & {
    retryDelayMs?: number;
    /**
     * Test seam (round-13 C2): replaces the per-attempt runner, so a test
     * can simulate the old-core shape the retry gate must fail closed on -
     * an attempt that sent an invocation but delivered no handle. Production
     * never sets it.
     */
    attemptRunner?: typeof streamCopilotTurn;
  },
): Promise<void> {
  const conversation = options.conversation ?? createCopilotConversation();
  // Round-13 C2: the per-attempt runner, injectable for the gate tests.
  const runAttempt = options.attemptRunner ?? streamCopilotTurn;
  let emittedAny = false;
  const log = options.log ?? (() => {});
  const callbacks: StreamCallbacks = {
    ...options.callbacks,
    onText: (delta) => {
      if (delta) emittedAny = true;
      options.callbacks.onText(delta);
    },
    ...(options.callbacks.onTextSnapshot ? {
      onTextSnapshot: (text: string) => {
        // Preserve the existing retry gate even though append-only onText
        // is not called for an opted-in snapshot consumer.
        if (text) emittedAny = true;
        options.callbacks.onTextSnapshot!(text);
      },
    } : {}),
  };

  // The wrapper's own contract handle, created up front so the consumer's
  // callback fires synchronously (see streamCopilotTurn).
  let resolveSettled!: () => void;
  let rejectSettled!: (error: unknown) => void;
  const settledPromise = new Promise<void>((resolve, reject) => {
    resolveSettled = resolve;
    rejectSettled = reject;
  });
  let resolveTeardown!: () => void;
  let rejectTeardown!: (error: Error) => void;
  const teardownPromise = new Promise<void>((resolve, reject) => {
    resolveTeardown = resolve;
    rejectTeardown = reject;
  });
  void teardownPromise.catch(() => {});
  let attemptsOpen = 0;
  let attemptsDone = false;
  let teardownFailed = false;
  let wrapperTeardownDecided = false;
  const maybeResolveTeardown = () => {
    if (wrapperTeardownDecided || teardownFailed || !attemptsDone || attemptsOpen > 0) return;
    wrapperTeardownDecided = true;
    resolveTeardown();
  };
  // Round-10 C3/C4, round-11 C3: the wrapper's hardCancel fans out to every
  // attempt, ends the retry backoff wait early, and blocks any further
  // attempt from being dispatched. Idempotent at the wrapper level too; an
  // attempt that starts LATER (the retry) is hard-cancelled the moment its
  // handle arrives.
  const attemptHardCancels: Array<() => void> = [];
  let wrapperHardCancelRequested = false;
  // The backoff wait aborts on either the caller's signal or a wrapper
  // hardCancel, so a hardCancel during the backoff takes effect immediately.
  const backoffController = new AbortController();
  const onOuterAbort = () => backoffController.abort();
  if (options.signal.aborted) backoffController.abort();
  else options.signal.addEventListener("abort", onOuterAbort, { once: true });
  const hardCancel = (): void => {
    if (wrapperHardCancelRequested) return;
    wrapperHardCancelRequested = true;
    backoffController.abort();
    for (const cancel of attemptHardCancels) cancel();
  };
  try {
    options.onTurnHandle?.({
      settled: settledPromise,
      teardown: teardownPromise,
      hardCancel,
    });
  } catch (error) {
    debug(
      "ws",
      `onTurnHandle callback threw: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  // Each attempt reports its own teardown here instead of to the consumer.
  // Round-12 C3: the teardown promises are also kept per attempt, so the
  // retry gate can wait on the previous attempt's teardown outcome.
  const attemptTeardowns: Promise<void>[] = [];
  // Round-13 C2: whether any attempt let a chat invocation leave on its
  // transport, tracked through the onInvocationSent seam INDEPENDENTLY of
  // handle delivery, so the no-handle retry path can fail closed instead of
  // assuming a missing handle means no transport work happened.
  let invocationSentSeen = false;
  const attemptOptions = {
    ...options,
    conversation,
    callbacks,
    onInvocationSent: () => {
      invocationSentSeen = true;
      try {
        options.onInvocationSent?.();
      } catch (error) {
        debug(
          "ws",
          `onInvocationSent callback threw: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    onTurnHandle: (handle: CopilotTurnHandle) => {
      attemptsOpen++;
      attemptTeardowns.push(handle.teardown);
      if (handle.hardCancel) {
        attemptHardCancels.push(handle.hardCancel);
        if (wrapperHardCancelRequested) handle.hardCancel();
      }
      handle.teardown.then(
        () => {
          attemptsOpen--;
          maybeResolveTeardown();
        },
        (error: Error) => {
          // Round-10 C4: the FIRST attempt teardown rejection rejects the
          // wrapper's teardown, whatever the other attempts do later.
          if (!wrapperTeardownDecided) {
            wrapperTeardownDecided = true;
            rejectTeardown(error);
          }
          teardownFailed = true;
          attemptsOpen--;
        },
      );
    },
  };

  const run = async (): Promise<void> => {
    try {
      await runAttempt(attemptOptions);
    } catch (error) {
      // Round-11 C3: a wrapper hardCancel blocks the retry outright.
      if (
        emittedAny ||
        options.signal.aborted ||
        wrapperHardCancelRequested ||
        !isRetryableClientError(error)
      )
        throw error;
      log(t("log.retrying", error instanceof Error ? error.message : String(error)));
      debug(
        "ws",
        `retrying the turn once in ${options.retryDelayMs ?? 1200} ms (nothing had been shown yet)`,
        error,
      );
      // Round-12 C3: gate the retry on attempt 1's teardown. The next
      // attempt is dispatched only once attempt 1's teardown has RESOLVED
      // and the backoff has elapsed; while the teardown is pending the
      // wrapper waits, and if it REJECTS the retry is skipped (fail closed:
      // upstream idempotency of a repeated invocation is not proven). A
      // wrapper hardCancel or the caller's abort ends the wait early.
      const firstTeardown = attemptTeardowns[0];
      if (firstTeardown) {
        let firstOutcome: "resolved" | "rejected" | undefined;
        const outcomeSeen = firstTeardown.then(
          () => {
            firstOutcome = "resolved";
          },
          () => {
            firstOutcome = "rejected";
          },
        );
        // The wait ends when both the backoff and the teardown outcome are
        // in, or early when the backoff signal aborts (wrapper hardCancel or
        // the caller's abort).
        await Promise.race([
          Promise.all([
            delay(options.retryDelayMs ?? 1200, backoffController.signal),
            outcomeSeen,
          ]),
          new Promise<void>((resolve) => {
            const backoffSignal = backoffController.signal;
            if (backoffSignal.aborted) resolve();
            else backoffSignal.addEventListener("abort", () => resolve(), { once: true });
          }),
        ]);
        if (wrapperHardCancelRequested) throw new CopilotClientError("__CANCELLED__");
        if (options.signal.aborted) throw error;
        if (firstOutcome !== "resolved") {
          // The teardown rejected (or the wait was cut short without a
          // confirmed resolution): skip the retry, fail with attempt 1's own
          // error. The wrapper's teardown promise already carries the
          // teardown rejection for the consumer.
          debug(
            "ws",
            `retry skipped: attempt 1 teardown ${firstOutcome ?? "unconfirmed"} (upstream teardown not confirmed dead)`,
          );
          throw error;
        }
      } else if (invocationSentSeen) {
        // Round-13 C2, the old-core shape: a chat invocation LEFT on a
        // transport but no handle was delivered, so no teardown promise
        // exists to gate the retry on. Fail closed twice over: no attempt
        // N+1 is dispatched into a possibly-still-running upstream turn,
        // and the wrapper's own teardown must not RESOLVE (a consumer
        // releases a quarantined conversation key only on resolution, and
        // here the upstream operation's death is unconfirmed).
        if (!wrapperTeardownDecided) {
          wrapperTeardownDecided = true;
          rejectTeardown(
            new CopilotUnconfirmedTeardownError(
              "a chat invocation was sent but no turn handle was delivered; upstream teardown unconfirmed",
            ),
          );
        }
        teardownFailed = true;
        debug(
          "ws",
          "retry skipped: an invocation was sent but no turn handle was delivered (no teardown to gate on)",
        );
        throw error;
      } else {
        // No handle was delivered and no invocation ever left, so the
        // failure happened before any transport work: nothing upstream exists
        // and the retry is safe. (Round-13 C2: this branch is reachable only
        // when the onInvocationSent seam never fired; in current core
        // onTurnHandle fires synchronously before any transport work, so a
        // missing handle already implies this - the seam makes the
        // implication enforced rather than assumed.)
        await delay(options.retryDelayMs ?? 1200, backoffController.signal);
        if (wrapperHardCancelRequested) throw new CopilotClientError("__CANCELLED__");
        if (options.signal.aborted) throw error;
      }
      await runAttempt(attemptOptions);
    }
  };

  try {
    await run();
    resolveSettled();
  } catch (error) {
    rejectSettled(error);
  } finally {
    attemptsDone = true;
    maybeResolveTeardown();
  }
  return settledPromise;
}

/**
 * Produce the wss URL to connect to. We always build this from the token's own
 * claims (`oid`/`tid`; an encrypted token's come from the socket URL it was
 * captured from, see `claimsInSocketUrl`) instead of replaying the browser's captured `endpoint`,
 * even when one is available — its `variants` query string turns on the real
 * web app's feature set (native plugins, rich message types), which is the
 * same thing that breaks our text-based tool-call protocol (see
 * {@link buildInvocationArgs}). The default host/path below is what BizChat's
 * `officeweb` surface actually expects; if Microsoft ever rotates it (e.g.
 * `Chathub` → `ChatHubV2`) it needs to change here for everyone.
 */
function buildEndpoint(
  profile: CopilotProfile,
  conversationId: string,
  sessionKey: string,
  requestId: string,
  base: string,
  mode: TurnMode,
  scenario: { scenario: string; licenseType?: string },
): string {
  // The session id in the URL must be STABLE across the turns of one
  // conversation (github.com/cramt/m365-copilot-proxy docs: each turn opens a
  // fresh WebSocket but reuses the same ConversationId and X-SessionId), while
  // the clientrequestid is fresh per turn: it identifies the request, and
  // reusing it makes a continuation look like a duplicate of the previous
  // turn. A fresh random session id per connection made continued WEB: turns
  // answer with empty content (or the previous turn's answer): upstream keys
  // the web-mode conversation state on the session id, so a continuation that
  // arrives with a new one is treated as an unknown session on an existing
  // conversation. The conversation's sessionKey is stable per conversation
  // and already goes out as the X-RoutingParameter-SessionKey header, so it
  // is the natural session id.
  const oid = profile.claims?.oid ?? "";
  const tid = profile.claims?.tid ?? "";
  const params = new URLSearchParams({
    access_token: profile.accessToken,
    ConversationId: conversationId,
    chatsessionid: sessionKey,
    clientrequestid: requestId,
    "X-SessionId": sessionKey,
    source: "officeweb",
    product: "Office",
    agentHost: "Bizchat.FullScreen",
    scenario: scenario.scenario,
  });
  if (scenario.licenseType) params.set("licenseType", scenario.licenseType);
  // A web turn carries the web app's feature flags too (see above): they are
  // what turns its plugins on.
  const variants = mode === "web" ? capturedVariants(profile.endpoint) : undefined;
  if (variants) params.set("variants", variants);
  if (temporaryChat) params.set("disableMemory", "1");
  // A pasted profile's claims are not signed: they must stay one path segment.
  return `${base}/${encodeURIComponent(oid)}@${encodeURIComponent(tid)}?${params.toString()}`;
}

/** `…/m365Copilot/Chathub` → `…/m365Copilot/UploadFile`, over https (http for a local mock). */
function uploadUrlFor(base: string): string {
  return `${base.replace(/^ws/i, "http").replace(/\/Chathub\/?$/i, "")}/UploadFile`;
}

const MODEL_MENU_TIMEOUT_MS = 10_000;

/**
 * The account's model menu — what the web app's model picker offers it — from
 * `GET /m365Copilot/getgptlist` with the chat token. The menu depends on the
 * scenario, so a work account's is asked on both: the paid one adds the
 * Microsoft 365 Copilot licence's models (see combineMenus), and it failing
 * leaves just the included one. Throws when there is no menu; the caller keeps
 * the last one.
 */
export interface ModelMenuObservation {
  readonly source: "getgptlist";
  readonly scenario: string;
  readonly status: "success" | "empty" | "failed" | "not_applicable";
  readonly observedAt: number;
  readonly selectors: readonly string[];
  readonly menus?: readonly ModelMenuGroup[];
}
export interface ModelMenuObservations {
  readonly included: ModelMenuObservation;
  readonly paid: ModelMenuObservation;
}

export async function fetchModelMenu(options: {
  onObservations?: (observations: ModelMenuObservations) => void;
  profile: CopilotProfile;
  /** Like {@link streamCopilotTurn}'s: the tests' local mock. */
  endpointBase?: string;
}): Promise<ModelEntry[]> {
  const { profile } = options;
  const base =
    options.endpointBase ?? testEndpointBase ?? `${DEFAULT_ENDPOINT_HOST}${DEFAULT_ENDPOINT_PATH}`;
  const baseUrl = `${base.replace(/^ws/i, "http").replace(/\/Chathub\/?$/i, "")}/getgptlist`;
  const menuFor = async (scenario: {
    scenario: string;
    licenseType?: string;
  }): Promise<ParsedModelMenu> => {
    const params = new URLSearchParams({ request: "{}" });
    if (scenario.licenseType) params.set("licenseType", scenario.licenseType);
    const url = `${baseUrl}?${params.toString()}`;
    const startedAt = Date.now();
    debug("models", `→ GET getgptlist (${scenario.scenario})`, () => ({ url }));
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${profile.accessToken}`,
        "X-Scenario": scenario.scenario,
        Origin: profile.origin,
        Referer: `${profile.origin.replace(/\/$/, "")}/`,
        "User-Agent": profile.userAgent,
      },
      signal: AbortSignal.timeout(MODEL_MENU_TIMEOUT_MS),
    });
    const body = await response.text();
    debug("models", `← getgptlist ${response.status} (${Date.now() - startedAt} ms)`);
    if (!response.ok)
      throw describeUpgradeFailure(response.status, response.statusText, profile.accessToken);
    let menu: ParsedModelMenu | null = null;
    try {
      menu = parseModelMenus(JSON.parse(body));
    } catch {
      /* not JSON: reported below */
    }
    if (!menu) throw new CopilotClientError(`getgptlist: no model menu (${truncate(body, 200)})`);
    debug("models", `model menu (${scenario.scenario}): ${menu.entries.length} models`, menu);
    return menu;
  };
  const included = scenarioFor(profile, false);
  const paid = scenarioFor(profile, true);
  const sameScenario = paid.scenario === included.scenario && paid.licenseType === included.licenseType;
  const [includedMenu, paidMenu] = await Promise.allSettled([
    menuFor(included),
    sameScenario ? Promise.resolve(null) : menuFor(paid),
  ]);
  const observation = (scenario: string, outcome: PromiseSettledResult<ParsedModelMenu | null>): ModelMenuObservation => ({
    source: "getgptlist", scenario, observedAt: Date.now(),
    status: outcome.status === "rejected" ? "failed" :
      outcome.value === null ? "not_applicable" : outcome.value.menus.some(menu=>menu.selectors.length>0) ? "success" : "empty",
    selectors: outcome.status === "fulfilled" ? (outcome.value?.entries ?? []).map(entry => entry.tone) : [],
    ...(outcome.status==="fulfilled"&&outcome.value?{menus:outcome.value.menus}:{}),
  });
  options.onObservations?.({
    included: observation(included.scenario, includedMenu),
    paid: observation(paid.scenario, paidMenu),
  });
  // Preserve admission policy: a paid menu is not a substitute for a failed
  // included lookup. Keep observation provenance independent of routing.
  if (includedMenu.status === "rejected") throw includedMenu.reason;
  return combineMenus(includedMenu.value.entries, paidMenu.status === "fulfilled" ? paidMenu.value?.entries??null : null);
}

/**
 * Upload the turn's images the way the web app uploads a pasted one: a form
 * POST to `UploadFile` with the chat token, tied to the conversation, which
 * answers with a `docId`; the chat message then carries an `ImageFile`
 * annotation per image (cramt/m365-copilot-proxy, docs §4, core/image-input.ts).
 * Returns the annotations of those that made it.
 */
async function uploadImages(options: {
  images: readonly TurnImage[];
  uploadUrl: string;
  profile: CopilotProfile;
  conversationId: string;
  scenario: string;
  signal: AbortSignal;
  scope: string;
  onSkipped: (reason: string) => void;
}): Promise<Record<string, unknown>[]> {
  const { images, profile, signal, scope } = options;
  const annotations: Record<string, unknown>[] = [];
  if (images.length > MAX_TURN_IMAGES)
    options.onSkipped(t("client.image.tooMany", images.length - MAX_TURN_IMAGES, MAX_TURN_IMAGES));
  for (const [index, image] of images.slice(-MAX_TURN_IMAGES).entries()) {
    if (signal.aborted) break;
    const mime =
      image.mimeType.toLowerCase() === "image/jpg" ? "image/jpeg" : image.mimeType.toLowerCase();
    const fileType = IMAGE_FILE_TYPES[mime];
    if (!fileType) {
      options.onSkipped(t("client.image.type", image.mimeType));
      continue;
    }
    if (image.data.byteLength > MAX_IMAGE_BYTES) {
      options.onSkipped(
        t(
          "client.image.tooBig",
          Math.ceil(image.data.byteLength / (1024 * 1024)),
          MAX_IMAGE_BYTES / (1024 * 1024),
        ),
      );
      continue;
    }
    const form = new URLSearchParams({
      scenario: "UploadImage",
      conversationId: options.conversationId,
      FileBase64: `data:${mime};base64,${Buffer.from(image.data).toString("base64")}`,
    });
    for (const set of ["cwcgptvsan", "flux_v3_gptv_enable_upload_multi_image_in_turn_wo_ch"])
      form.append("optionsSets", set);
    const startedAt = Date.now();
    debug(
      scope,
      `→ UploadFile: image ${index + 1} (${mime}, ${image.data.byteLength} bytes)`,
      () => ({ url: options.uploadUrl }),
    );
    try {
      const response = await fetch(options.uploadUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${profile.accessToken}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Scenario": options.scenario,
          "X-Variants": "feature.EnableImageSupportInUploadFile",
          Origin: profile.origin,
          Referer: `${profile.origin.replace(/\/$/, "")}/`,
          "User-Agent": profile.userAgent,
        },
        body: form,
        signal,
      });
      const body = await response.text();
      debug(scope, `← UploadFile ${response.status} (${Date.now() - startedAt} ms)`, body);
      if (!response.ok) throw new Error(`UploadFile ${response.status}: ${truncate(body, 200)}`);
      let docId: unknown;
      try {
        docId = (JSON.parse(body) as { docId?: unknown }).docId;
      } catch {
        /* not JSON: reported below */
      }
      if (typeof docId !== "string" || !docId)
        throw new Error(`UploadFile: no docId (${truncate(body, 200)})`);
      annotations.push({
        id: docId,
        messageAnnotationType: "ImageFile",
        messageAnnotationMetadata: {
          "@type": "File",
          annotationType: "File",
          fileType,
          fileName: `image-${annotations.length + 1}.${fileType}`,
        },
      });
    } catch (error) {
      if (signal.aborted) break;
      options.onSkipped(
        t("client.image.upload", error instanceof Error ? error.message : String(error)),
      );
    }
  }
  return annotations;
}

/** The lowercased extension of a file name, without the dot ("Report.PDF" → "pdf"). */
function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot === -1 ? "" : fileName.slice(dot + 1).toLowerCase();
}

/** The next byte offset a 202 chunk answer asks for, from its nextExpectedRanges ("4259840-" → 4259840). */
function nextRangeStart(body: string): number | null {
  try {
    const ranges = (JSON.parse(body) as { nextExpectedRanges?: unknown }).nextExpectedRanges;
    if (!Array.isArray(ranges)) return null;
    for (const range of ranges) {
      if (typeof range !== "string") continue;
      const match = /^(\d+)-/.exec(range);
      if (match) return Number(match[1]);
    }
  } catch {
    /* not JSON: reported by the caller as a failed chunk */
  }
  return null;
}

/**
 * Upload the turn's documents the way the web app uploads an attached file —
 * NOT through BizChat's UploadFile (images only), but through Microsoft Graph:
 *
 *   1. POST `…/me/drive/special/copilotuploads:/<name>:/createUploadSession`
 *      with the Graph token, which answers with a pre-authenticated uploadUrl
 *      (valid ~15 minutes) into the account's OneDrive "Microsoft Copilot Chat
 *      Files" folder. Side effect to know about: the file PERSISTS there.
 *   2. PUT the bytes to that uploadUrl in chunks (no Authorization header — the
 *      URL is pre-authenticated), `Content-Range: bytes <start>-<end>/<total>`.
 *      Intermediate chunks answer 202 with nextExpectedRanges; the final chunk
 *      answers 201 Created with the uploaded item's metadata.
 *   3. The chat message then carries a `LocalFile` annotation per file:
 *      `{id: "SPO_<CID>_<itemId>", text: fileName, url: webUrl}` where itemId
 *      is the item's full "<CID>!s…" id and CID the part before the "!".
 *
 * Returns the annotations of the files that made it; one that fails is reported
 * through `onSkipped` and left out, not the whole turn. Exported so hosts can
 * drive (and test) the Graph flow without standing up a whole BizChat turn.
 */
export async function uploadFiles(options: {
  files: readonly TurnFile[];
  /** Graph token (Files.ReadWrite) or a provider callback; resolved once per call. */
  graphAccessToken: string | (() => Promise<string>) | undefined;
  signal: AbortSignal;
  scope: string;
  onSkipped: (reason: string) => void;
  /** Like {@link streamCopilotTurn}'s endpointBase: the tests' local mock. */
  graphBaseUrl?: string;
  /**
   * Full URL prefix before `/special/copilotuploads:`; defaults to
   * `{graphBaseUrl}/me/drive`. Hosts point this at the OneDrive personal
   * content API (`https://my.microsoftpersonalcontent.com/personal/{cid}/_api/v2.0/drive`)
   * when their upload token is usable there but not on graph.microsoft.com:
   * broker-issued Graph tokens are bound to the browser session and are
   * rejected (401) when replayed server-side, while personal-content tokens
   * are plain bearer credentials.
   */
  driveBaseUrl?: string;
}): Promise<Record<string, unknown>[]> {
  const { files, signal, scope } = options;
  const annotations: Record<string, unknown>[] = [];
  if (files.length === 0) return annotations;
  if (files.length > MAX_TURN_FILES)
    options.onSkipped(t("client.file.tooMany", files.length - MAX_TURN_FILES, MAX_TURN_FILES));
  const selected = files.slice(-MAX_TURN_FILES);

  // The token is resolved once per turn, not once per file.
  let token: string | null = null;
  if (typeof options.graphAccessToken === "function") {
    try {
      token = await options.graphAccessToken();
    } catch (error) {
      options.onSkipped(
        t("client.file.tokenError", error instanceof Error ? error.message : String(error)),
      );
      return annotations;
    }
  } else {
    token = options.graphAccessToken ?? null;
  }
  if (!token) {
    options.onSkipped(t("client.file.noToken"));
    return annotations;
  }

  const graphBaseUrl = options.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL;
  const driveBaseUrl = options.driveBaseUrl ?? `${graphBaseUrl}/me/drive`;
  for (const file of selected) {
    if (signal.aborted) break;
    const extension = fileExtension(file.fileName);
    if (!DOCUMENT_FILE_EXTENSIONS.has(extension)) {
      options.onSkipped(t("client.file.type", file.fileName));
      continue;
    }
    if (file.data.byteLength > MAX_FILE_BYTES) {
      options.onSkipped(
        t(
          "client.file.tooBig",
          Math.ceil(file.data.byteLength / (1024 * 1024)),
          MAX_FILE_BYTES / (1024 * 1024),
        ),
      );
      continue;
    }
    try {
      annotations.push(await uploadOneFile({ file, token, signal, scope, driveBaseUrl }));
    } catch (error) {
      if (signal.aborted) break;
      options.onSkipped(
        t("client.file.upload", error instanceof Error ? error.message : String(error)),
      );
    }
  }
  return annotations;
}

/** One file through the three Graph steps above; throws on any failure. */
async function uploadOneFile(options: {
  file: TurnFile;
  token: string;
  signal: AbortSignal;
  scope: string;
  driveBaseUrl: string;
}): Promise<Record<string, unknown>> {
  const { file, token, signal, scope } = options;

  // Step 1: the upload session. The folder alias `copilotuploads` is the
  // account's "Microsoft Copilot Chat Files" folder in OneDrive.
  const sessionUrl = `${options.driveBaseUrl}/special/copilotuploads:/${encodeURIComponent(file.fileName)}:/createUploadSession`;
  const startedAt = Date.now();
  debug(
    scope,
    `→ createUploadSession: ${file.fileName} (${file.data.byteLength} bytes)`,
    () => ({ url: sessionUrl }),
  );
  const sessionResponse = await fetch(sessionUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: GRAPH_UPLOAD_PREFER,
    },
    body: JSON.stringify({
      item: { "@microsoft.graph.conflictBehavior": "replace", name: file.fileName },
    }),
    signal,
  });
  const sessionBody = await sessionResponse.text();
  debug(scope, `← createUploadSession ${sessionResponse.status} (${Date.now() - startedAt} ms)`);
  if (!sessionResponse.ok)
    throw new Error(`createUploadSession ${sessionResponse.status}: ${truncate(sessionBody, 200)}`);
  let uploadUrl: unknown;
  try {
    uploadUrl = (JSON.parse(sessionBody) as { uploadUrl?: unknown }).uploadUrl;
  } catch {
    /* not JSON: reported below */
  }
  if (typeof uploadUrl !== "string" || !uploadUrl)
    throw new Error(`createUploadSession: no uploadUrl (${truncate(sessionBody, 200)})`);

  // Step 2: the chunked PUT. Every chunk but the last is GRAPH_CHUNK_BYTES
  // (a multiple of 320 KiB, as Graph requires). A 202 means "send the next
  // range" — its nextExpectedRanges says where, so a resumed session continues
  // at the offset the server asks for rather than assuming end + 1.
  const total = file.data.byteLength;
  let start = 0;
  let item: Record<string, unknown> | null = null;
  while (start < total) {
    const end = Math.min(start + GRAPH_CHUNK_BYTES, total) - 1;
    const chunkResponse = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Range": `bytes ${start}-${end}/${total}`,
        // The uploadUrl is pre-authenticated, but the personal-content
        // endpoint enforces an MBI_SSL context policy that rejects
        // unauthenticated PUTs from non-browser clients (401 BadContextToken);
        // the web app's own captures carry the bearer token on these PUTs, so
        // we send it too. Pre-authenticated URLs tolerate the extra header.
        Authorization: `Bearer ${token}`,
      },
      // slice (not subarray) so the chunk is a fresh Uint8Array<ArrayBuffer>,
      // which fetch's BodyInit accepts.
      body: file.data.slice(start, end + 1),
      signal,
    });
    const chunkBody = await chunkResponse.text();
    debug(scope, `← chunk bytes ${start}-${end}/${total} → ${chunkResponse.status}`);
    if (chunkResponse.status === 202) {
      const next = nextRangeStart(chunkBody) ?? end + 1;
      // A 202 that asks for a byte we already sent would spin forever.
      if (next <= start)
        throw new Error(`chunk upload: the server asked for byte ${next} after bytes ${start}-${end} (no progress)`);
      start = next;
      continue;
    }
    if (chunkResponse.status === 200 || chunkResponse.status === 201) {
      try {
        item = JSON.parse(chunkBody) as Record<string, unknown>;
      } catch {
        item = null;
      }
      if (!item) throw new Error(`chunk upload: no item metadata (${truncate(chunkBody, 200)})`);
      break;
    }
    throw new Error(`chunk upload ${chunkResponse.status}: ${truncate(chunkBody, 200)}`);
  }
  if (!item) throw new Error("chunk upload: the session ended without a final item response");

  // Step 3: the LocalFile annotation. The item id is "<CID>!s<hex>"; the
  // annotation id is "SPO_<CID>_<itemId>", as the web app's captured frames do.
  const itemId = typeof item.id === "string" ? item.id : "";
  if (!itemId) throw new Error("chunk upload: the uploaded item has no id");
  const cid = itemId.split("!")[0] ?? "";
  return {
    id: `SPO_${cid}_${itemId}`,
    text: file.fileName,
    url: typeof item.webUrl === "string" ? item.webUrl : "",
    messageAnnotationType: "LocalFile",
  };
}

/** The `variants` query parameter of the captured endpoint, if any. */
export function capturedVariants(endpoint: string | null | undefined): string | undefined {
  if (!endpoint) return undefined;
  try {
    return new URL(endpoint.replace(/^wss?:/, "https:")).searchParams.get("variants") || undefined;
  } catch {
    return undefined;
  }
}
