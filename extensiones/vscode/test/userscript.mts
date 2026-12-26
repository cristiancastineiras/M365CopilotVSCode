/**
 * Black-box tests of the GENERATED userscript (m365copilot-token.user.js):
 * it runs in a `vm` context with a fake page (WebSocket, fetch, XHR, MSAL
 * cache) and a fake Tampermonkey (GM_* storage, GM_xmlhttpRequest), and the
 * assertions look only at what it stores and what it sends to VS Code.
 *
 * Run: node --experimental-strip-types --import ./test/register.mjs test/userscript.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {webcrypto} from "node:crypto";

const SCRIPT = readFileSync(new URL("../m365copilot-token.user.js", import.meta.url), "utf8");
const CAPTURE_KEY = "m365copilot.capture.v1";
const SYNC_KEY = "m365copilot.sync.v1";

const b64url = (value: unknown) =>
  Buffer.from(JSON.stringify(value))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
function jwt(minutes: number, extra: Record<string, unknown> = {}): string {
  return `${b64url({ alg: "none" })}.${b64url({
    aud: "https://substrate.office.com/sydney",
    oid: "o",
    tid: "t",
    upn: "someone@contoso.com",
    exp: Math.floor(Date.now() / 1000) + minutes * 60,
    ...extra,
  })}.sig`;
}

function storage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, String(value)),
    removeItem: (key: string) => void map.delete(key),
  };
}

interface Request {
  method: string;
  url: string;
  data?: string;
  redirect?:string;
  anonymous?:boolean;
}

/** What VS Code's local server answers on `/health`. */
const HEALTH = JSON.stringify({
  status: "ok",
  service: "m365-copilot-vscode",
  pendingSignOut: null,
});

/**
 * Load the userscript into a fake page. `vscode` decides what the local server
 * answers (0 = down): a status — a 2xx on `/health` carries VS Code's own
 * answer — or a status with the body some other program would send.
 */
function load(
  options: {
    top?: boolean;
    localStorage?: Record<string, string>;
    vscode?: (request: Request) => number | { status: number; body: string; finalUrl?:string };
    configuredPorts?:number[];
    manager?:{scriptHandler:string;version:string};
    persisted?:Map<string,unknown>; failSyncRead?:()=>boolean;
  } = {},
) {
  const gm=options.persisted??new Map<string,unknown>();
  if(options.configuredPorts)gm.set("m365copilot.receiverPorts.v1",options.configuredPorts);
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const requests: Request[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const menus:string[]=[];
  const menuHandlers:Array<()=>void>=[];
  const intervals:Array<{fn:()=>void;ms:number}>=[];
  const answer = options.vscode ?? (() => 200);

  class FakeSocket {
    readonly url: string;
    readonly sent: unknown[] = [];
    constructor(url: string) {
      this.url = url;
    }
    send(data: unknown) {
      this.sent.push(data);
    }
  }
  class FakeXhr {
    readonly headers: Record<string, string> = {};
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
  }
  const window: Record<string, unknown> = {
    localStorage: storage(options.localStorage),
    sessionStorage: storage(),
    WebSocket: FakeSocket,
    XMLHttpRequest: FakeXhr,
    fetch: () => Promise.resolve("fetched"),
    addEventListener() {},
    open() {},
  };
  window.self = window;
  window.top = options.top === false ? {} : window;

  const sandbox = {
    window,
    unsafeWindow: window,
    document: {
      readyState: "loading",
      visibilityState: "visible",
      addEventListener() {},
      getElementById: () => null,
    },
    location: {
      origin: "https://m365.cloud.microsoft",
      href: "https://m365.cloud.microsoft/chat/",
      reload() {},
    },
    navigator: { language: "en-US", userAgent: "Test UA" },
    URL,
    TextDecoder,
    TextEncoder,
    crypto:webcrypto,
    atob,
    Headers,
    Request: globalThis.Request,
    setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }),
    setInterval:(fn:()=>void,ms:number)=>{intervals.push({fn,ms});return 0;},
    clearTimeout() {},
    GM_info:options.manager??{scriptHandler:"Tampermonkey",version:"5.6.6242"},
    GM_getValue: (key: string, fallback: unknown) => {if(key===SYNC_KEY&&options.failSyncRead?.())throw new Error("synthetic read failure");return gm.has(key) ? gm.get(key) : fallback;},
    GM_setValue: (key: string, value: unknown) => {
      const old = gm.get(key);
      gm.set(key, value);
      for (const listener of listeners.get(key) ?? []) listener(key, old, value, false);
    },
    GM_addValueChangeListener: (key: string, listener: (...args: unknown[]) => void) => {
      listeners.set(key, [...(listeners.get(key) ?? []), listener]);
      return 1;
    },
    GM_setClipboard() {},
    GM_registerMenuCommand:(caption:string,fn:()=>void)=>{menus.push(caption);menuHandlers.push(fn);},
    GM_xmlhttpRequest: (
      details: Request & { onload: (r: unknown) => void; onerror: (r: unknown) => void },
    ) => {
      requests.push({method:details.method,url:details.url,data:details.data,redirect:details.redirect,anonymous:details.anonymous});
      const reply = answer(details);
      const status = typeof reply === "number" ? reply : reply.status;
      const healthy = details.url.endsWith("/health") && status >= 200 && status < 300;
      const responseText = typeof reply === "number" ? (healthy ? HEALTH : "") : reply.body;
      queueMicrotask(() =>
        status?details.onload({status,responseText,finalUrl:typeof reply==="number"?details.url:reply.finalUrl??details.url}):details.onerror({}),
      );
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(SCRIPT, sandbox);

  const read = (key: string) => {
    const raw = gm.get(key);
    return typeof raw === "string" ? JSON.parse(raw) : {};
  };
  return {
    window,
    requests,
    timers,
    menus,intervals,menuHandlers,gm,
    capture: () => read(CAPTURE_KEY),
    sync: () => read(SYNC_KEY),
    posts: () => requests.filter((request) => request.method === "POST"),
    openSocket: (url: string) => new (window.WebSocket as typeof FakeSocket)(url),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

async function testWebSocketCaptureAndSync() {
  const page = load();
  const token = jwt(60);
  const socket = page.openSocket(
    `wss://substrate.office.com/m365Copilot/Chathub/o@t?access_token=${token}&ConversationId=c1&source=officeweb`,
  );
  await settle();
  const capture = page.capture();
  assert.equal(capture.accessToken, token);
  assert.equal(capture.tokenSource, "websocket-url");
  assert.equal(capture.claims.upn, "someone@contoso.com");
  // substrate.office.com is a Microsoft host: kept, without the volatile params.
  assert.equal(
    capture.endpoint,
    "wss://substrate.office.com/m365Copilot/Chathub/o@t?source=officeweb",
  );

  // Sent to VS Code right away, with the profile the extension expects.
  const [post] = page.posts();
  assert.equal(post.url, "http://localhost:51827/token");
  const profile = JSON.parse(post.data!);
  assert.equal(profile.accessToken, token);
  assert.equal(profile.userAgent, "Test UA");
  assert.equal(page.sync().syncedTokenExp, capture.claims.exp);
  assert.equal(page.sync().vscodeReachable, true);

  // The chat frame confirms the hub and stores the invocation template.
  socket.send(`${JSON.stringify({ type: 4, target: "chat", arguments: [{ tone: "magic" }] })}\x1e`);
  assert.equal(page.capture().endpointConfirmed, true);
  assert.deepEqual(page.capture().invocationTemplate, { tone: "magic" });
  assert.equal(socket.sent.length, 1, "the page still sends its frame");
  await settle();

  // Another model in the web app sends nothing: VS Code loads the account's model menu itself.
  const before = page.posts().length;
  socket.send(
    `${JSON.stringify({ type: 4, target: "chat", arguments: [{ tone: "Gpt_5_7_Chat" }] })}\x1e`,
  );
  await settle();
  assert.equal(page.capture().observedTones, undefined);
  assert.equal(page.posts().length, before);

  // Same token again: nothing new is sent.
  const posts = page.posts().length;
  page.openSocket(`wss://substrate.office.com/m365Copilot/Chathub/o@t?access_token=${token}`);
  await settle();
  assert.equal(page.posts().length, posts);
  console.log("  ✓ captura del WebSocket y envío inmediato a VS Code (una sola vez por token)");
}

async function testMsalCacheAndRenewal() {
  const first = jwt(30);
  const page = load({
    localStorage: {
      "msal.token.keys": "[]",
      "abc-login.windows.net-accesstoken-sydney": JSON.stringify({
        credentialType: "AccessToken",
        secret: first,
      }),
    },
  });
  await settle();
  assert.equal(page.capture().accessToken, first, "picked up from the MSAL cache at load");
  assert.equal(page.capture().tokenSource, "msal-cache");

  // The web app renews its token in the cache: the next scan picks it up even
  // though a token is already stored — the bug the old userscript had.
  const renewed = jwt(75);
  (page.window.localStorage as ReturnType<typeof storage>).setItem(
    "abc-login.windows.net-accesstoken-sydney",
    JSON.stringify({ secret: renewed }),
  );
  const tick = page.timers.find((timer) => timer.ms === 2000);
  assert.ok(tick, "a scan is scheduled");
  tick!.fn();
  await settle();
  assert.equal(page.capture().accessToken, renewed);
  assert.equal(
    JSON.parse(page.posts().at(-1)!.data!).accessToken,
    renewed,
    "the renewed token is sent too",
  );

  // Older and expired tokens never replace the current one.
  page.openSocket(`wss://substrate.office.com/Chathub/o@t?access_token=${jwt(10)}`);
  page.openSocket(`wss://substrate.office.com/Chathub/o@t?access_token=${jwt(-5)}`);
  assert.equal(page.capture().accessToken, renewed);
  // Nor does a token for another audience.
  page.openSocket(
    `wss://substrate.office.com/Chathub/o@t?access_token=${jwt(90, { aud: "https://graph.microsoft.com" })}`,
  );
  assert.equal(page.capture().accessToken, renewed);
  console.log(
    "  ✓ caché de MSAL: recoge el token renovado, y nunca uno más viejo, caducado o de otra audiencia",
  );
}

async function testHeadersAndVsCodeDown() {
  const page = load({ vscode: () => 0 });
  const token = jwt(60);
  await (page.window.fetch as (input: string, init: unknown) => Promise<unknown>)(
    "https://substrate.office.com/x",
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  await settle();
  assert.equal(page.capture().accessToken, token);
  assert.equal(page.capture().tokenSource, "fetch-header");
  assert.equal(page.sync().vscodeReachable, false);
  assert.equal(page.sync().lastError, "unreachable");
  assert.equal(page.sync().syncedTokenExp, null);

  const xhr = new (page.window.XMLHttpRequest as new () => {
    setRequestHeader(n: string, v: string): void;
  })();
  const newer = jwt(80);
  xhr.setRequestHeader("Authorization", `Bearer ${newer}`);
  assert.equal(page.capture().accessToken, newer);
  assert.equal(page.capture().tokenSource, "xhr-header");
  console.log(
    "  ✓ cabeceras fetch/XHR capturadas; con VS Code apagado no se da el token por sincronizado",
  );
}

async function testFramesAndMenu() {
  const frame = load({ top: false });
  frame.openSocket(`wss://substrate.office.com/Chathub/o@t?access_token=${jwt(60)}`);
  await settle();
  assert.ok(frame.capture().accessToken, "iframes capture too");
  assert.equal(frame.requests.length, 0, "but only the top frame talks to VS Code");
  assert.equal(frame.menus.length, 0);

  const top = load();
  await settle();
  assert.ok(
    top.requests.some((request) => request.method === "GET" && request.url.endsWith("/health")),
  );
  assert.equal(top.menus.length,5);
  console.log(
    "  ✓ iframes capturan sin hablar con VS Code; el marco principal comprueba la conexión y registra el menú",
  );
}

async function testEncryptedTokenOfPersonalAccounts() {
  const token = `${b64url({ alg: "dir", enc: "A256GCM" })}..aXY.${"Y".repeat(3000)}.dGFn`;
  const hub =
    "wss://substrate.office.com/m365Copilot/Chathub/00000000-0000-0000-ea11-3f83b27d9e04@84df9e7f-e9f6-40af-b435-aaaaaaaaaaaa";
  const query = "scenario=OfficeWebPremiumConsumerCopilot&licenseType=Premium";

  // In the MSAL cache nothing proves it is Copilot's.
  const page = load({ localStorage: { "some-key": JSON.stringify({ secret: token }) } });
  await settle();
  assert.equal(page.capture().accessToken, undefined);
  assert.equal(page.posts().length, 0);

  page.openSocket(`${hub}?access_token=${token}&ConversationId=c1&${query}`);
  await settle();
  const capture = page.capture();
  assert.equal(capture.accessToken, token);
  assert.deepEqual(capture.claims, {
    oid: "00000000-0000-0000-ea11-3f83b27d9e04",
    tid: "84df9e7f-e9f6-40af-b435-aaaaaaaaaaaa",
  });
  assert.equal(capture.endpoint, `${hub}?${query}`, "the long token does not cost the endpoint");

  // Sent to VS Code once, even with no `exp` to tell one token from another.
  assert.equal(page.posts().length, 1);
  const profile = JSON.parse(page.posts()[0].data!);
  assert.equal(profile.accessToken, token);
  assert.deepEqual(profile.claims, capture.claims);
  assert.equal(profile.endpoint, capture.endpoint, "its first send is already complete");
  assert.equal(typeof page.sync().syncedTokenExp, "number");
  page.openSocket(`${hub}?access_token=${token}&${query}`);
  await settle();
  assert.equal(page.posts().length, 1);
  console.log("  ✓ JWE de cuentas personales: se captura del hub del chat y se envía una vez");
}

/**
 * VS Code answers but refuses the token: what an extension older than 4.0.0 does
 * with an encrypted one. It must not count as sent, and the next attempt after
 * updating goes through by itself.
 */
async function testVsCodeRejectsTheToken() {
  let answer = 400;
  const page = load({ vscode: (request) => (request.method === "POST" ? answer : 200) });
  const hub =
    "wss://substrate.office.com/m365Copilot/Chathub/00000000-0000-0000-ea11-3f83b27d9e04@84df9e7f-e9f6-40af-b435-aaaaaaaaaaaa";
  const token = (fill: string) =>
    `${b64url({ alg: "dir", enc: "A256GCM" })}..aXY.${fill.repeat(40)}.dGFn`;
  page.openSocket(`${hub}?access_token=${token("Y")}`);
  await settle();
  assert.equal(page.sync().lastError, "HTTP 400");
  assert.equal(page.sync().vscodeReachable, true, "it does answer");
  assert.equal(page.sync().syncedTokenExp, null, "but it does not have the token");

  answer = 200;
  page.openSocket(`${hub}?access_token=${token("Z")}`);
  await settle();
  assert.equal(page.sync().lastError, null);
  assert.equal(typeof page.sync().syncedTokenExp, "number");
  console.log("  ✓ si VS Code rechaza el token queda dicho, y se recupera al aceptarlo");
}

/**
 * The usual port is reserved on the machine (Hyper-V, WSL2 or Docker on
 * Windows), so VS Code listens on a fallback one: the token still arrives,
 * and from then on it goes straight there.
 */
async function testVsCodeOnAFallbackPort() {
  const page=load({configuredPorts:[51827,41827],vscode:request=>request.url.includes(":41827/")?200:0});
  const hub="wss://substrate.office.com/m365Copilot/Chathub/o@t";
  page.openSocket(`${hub}?access_token=${jwt(60)}`);
  await settle();
  assert.deepEqual(page.posts().map(post=>post.url),["http://localhost:41827/token"],
    "read-only discovery chooses the configured fallback before the one write");
  assert.equal(page.sync().vscodeReachable,true);
  assert.equal(page.sync().lastError,null);
  assert.equal(typeof page.sync().syncedTokenExp,"number");
  page.openSocket(`${hub}?access_token=${jwt(90)}`);
  await settle();
  assert.equal(page.posts().length,2,"the renewed token needs a single request");
  assert.equal(page.posts()[1].url,"http://localhost:41827/token");
  console.log("  ✓ configured fallback discovered before credential POST");
}

/**
 * Something else listens on a fallback port and even answers `/health`: it is
 * not VS Code, so the token must never be posted to it.
 */
async function testForeignServerOnAFallbackPort() {
  const page = load({
    vscode: (request) =>
      request.url.includes(":41827/") ? { status: 200, body: JSON.stringify({ status: "ok" }) } : 0,
  });
  page.openSocket(`wss://substrate.office.com/m365Copilot/Chathub/o@t?access_token=${jwt(60)}`);
  await settle();
  assert.deepEqual(
    page.posts().map((post) => post.url),
    [],
    "no credential write to unavailable or foreign configured receiver",
  );
  assert.equal(page.sync().vscodeReachable, false);
  assert.equal(page.sync().lastError, "unreachable");
  console.log("  ✓ un programa ajeno en un puerto de reserva no recibe el token");
}

async function testAmbiguousWriteNoReplay(){
  let accepted=false;
  const page=load({configuredPorts:[51827,41827],vscode:request=>request.method==="GET"?200:accepted?200:0});
  const hub="wss://substrate.office.com/m365Copilot/Chathub/o@t";
  const token=jwt(60);
  page.openSocket(`${hub}?access_token=${token}`);
  await settle();
  assert.deepEqual(page.posts().map(p=>p.url),["http://localhost:51827/token"]);
  assert.equal(page.posts()[0]?.redirect,"error");
  assert.equal(page.posts()[0]?.anonymous,true);
  assert.equal(page.sync().syncedTokenExp,null);
  accepted=true;
  for(const timer of page.intervals)if(timer.ms===30_000)timer.fn();
  page.menuHandlers[1]?.();
  await settle();
  assert.equal(page.posts().length,1,"no automatic or manual replay of unresolved token");
  const reopened=load({persisted:page.gm,vscode:()=>200});
  reopened.menuHandlers[1]?.();
  await settle();
  assert.equal(reopened.posts().length,0,"unknown delivery survives userscript restart");
  page.openSocket(`${hub}?access_token=${jwt(90)}`);
  await settle();
  assert.equal(page.posts().length,2,"fresh token may send normally");
  assert.equal(page.posts()[1]?.url,"http://localhost:51827/token");
  console.log("  ✓ ambiguous status0 never causes alternate or same-token replay");
}
async function testRedirectAndUnsupportedManager(){
  const hub="wss://substrate.office.com/m365Copilot/Chathub/o@t";
  const unsupported=load({manager:{scriptHandler:"Violentmonkey",version:"2.32.0"}});
  unsupported.openSocket(`${hub}?access_token=${jwt(60)}`);
  await settle();
  assert.ok(unsupported.capture().accessToken);
  assert.equal(unsupported.posts().length,0,"unsupported redirect denial: capture only");
  const redirected=load({vscode:request=>request.method==="GET"?200:{status:200,body:"",finalUrl:"http://localhost:41827/token"}});
  redirected.openSocket(`${hub}?access_token=${jwt(60)}`);
  await settle();
  assert.equal(redirected.posts().length,1);
  assert.equal(redirected.sync().syncedTokenExp,null,"mismatched final URL is not confirmation");
  redirected.menuHandlers[1]?.();
  await settle();
  assert.equal(redirected.posts().length,1);
  console.log("  ✓ raw delivery requires documented redirect denial and exact final URL");
}
async function testStrictSyncStorage(){
  const hub="wss://substrate.office.com/m365Copilot/Chathub/o@t";
  const token=jwt(120);
  const page=load({vscode:request=>request.method==="GET"?200:0});
  page.openSocket(hub+"?access_token="+token);await settle();
  assert.equal(page.posts().length,1);
  const receipt=page.gm.get(SYNC_KEY);
  let arm=false;
  const reopened=load({persisted:page.gm,failSyncRead:()=>{if(!arm)return false;arm=false;return true;}});
  arm=true;reopened.menuHandlers[1]?.();await settle();
  assert.equal(reopened.posts().length,0);
  assert.deepEqual(JSON.parse(String(reopened.gm.get(SYNC_KEY))).uncertainTokenFingerprints,JSON.parse(String(receipt)).uncertainTokenFingerprints);
  reopened.gm.set(SYNC_KEY,"malformed");
  reopened.menuHandlers[1]?.();await settle();
  assert.equal(reopened.posts().length,0);
  assert.equal(reopened.gm.get(SYNC_KEY),"malformed");
  console.log("  ✓ transient/malformed sync storage never erases uncertain receipt or sends");
}
await testStrictSyncStorage();
await testAmbiguousWriteNoReplay();
await testRedirectAndUnsupportedManager();
await testWebSocketCaptureAndSync();
await testEncryptedTokenOfPersonalAccounts();
await testVsCodeRejectsTheToken();
await testVsCodeOnAFallbackPort();
await testForeignServerOnAFallbackPort();
await testMsalCacheAndRenewal();
await testHeadersAndVsCodeDown();
await testFramesAndMenu();
console.log("All userscript tests passed.");
