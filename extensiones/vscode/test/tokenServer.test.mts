/**
 * Token server pull-side tests: GET /token serves the stored profile to local
 * backends (m365-copilot-server) with the same origin policy as the POST.
 * Run: node --experimental-strip-types --import ./test/register.mjs test/tokenServer.test.mts
 */
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { parsePastedProfile } from "@m365copilot/core/bizchat";
import { TokenAutoRefreshServer } from "../src/tokenServer.ts";
import { ProfileStore } from "../src/secrets.ts";
import type { SecretStorage } from "vscode";

function fakeJwt(claims: Record<string, unknown>): string {
  const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${b64({ alg: "RS256", typ: "JWT" })}.${b64(claims)}.fakesig`;
}

const claims = {
  aud: "https://substrate.office.com",
  scp: "sydney",
  upn: "user@example.com",
  exp: Math.floor(Date.now() / 1000) + 3600,
};
const profile = parsePastedProfile(fakeJwt(claims));

function fakeStore(stored: unknown): ProfileStore {
  return {
    get: async () => stored,
    setFromPaste: async () => profile,
    clear: async () => {},
  } as unknown as ProfileStore;
}

async function freePort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

async function get(port: number, path: string, origin?: string): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  const res = await fetch(`http://localhost:${port}${path}`, { headers: origin ? { origin } : {} });
  // Headers is not indexable: materialize a plain record for assertions.
  const headers = Object.fromEntries(res.headers.entries()) as unknown as http.IncomingHttpHeaders;
  return { status: res.status, body: await res.text(), headers };
}

async function withServer(stored: unknown, fn: (port: number) => Promise<void>): Promise<void> {
  const port = await freePort();
  (globalThis as { __vscodeConfig?: unknown }).__vscodeConfig = {
    m365copilot: { "tokenServer.ports": [port] },
  };
  const server = new TokenAutoRefreshServer(fakeStore(stored));
  server.start();
  await new Promise((r) => setTimeout(r, 150)); // let listen() settle
  try {
    await fn(port);
  } finally {
    server.dispose();
    delete (globalThis as { __vscodeConfig?: unknown }).__vscodeConfig;
  }
}

let failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL ${name}`);
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  }
}

await test("GET /token serves the stored profile to a local client (no Origin)", async () => {
  await withServer(profile, async (port) => {
    const res = await get(port, "/token");
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).accessToken, profile.accessToken);
  });
});

await test("GET /token answers 404 when nothing is stored", async () => {
  await withServer(null, async (port) => {
    const res = await get(port, "/token");
    assert.equal(res.status, 404);
    assert.equal(JSON.parse(res.body).success, false);
  });
});

await test("GET /token is 403 for a cross-origin page from a non-allowed origin", async () => {
  await withServer(profile, async (port) => {
    const res = await get(port, "/token", "https://evil.example.com");
    assert.equal(res.status, 403);
    assert.equal(res.headers["access-control-allow-origin"], undefined);
  });
});

await test("GET /token is allowed for an allowed origin and carries CORS headers", async () => {
  await withServer(profile, async (port) => {
    const res = await get(port, "/token", "https://www.office.com");
    assert.equal(res.status, 200);
    assert.equal(res.headers["access-control-allow-origin"], "https://www.office.com");
    assert.match(String(res.headers["access-control-allow-methods"]), /GET/);
    assert.equal(JSON.parse(res.body).accessToken, profile.accessToken);
  });
});

await test("GET /health still works and unknown paths 404", async () => {
  await withServer(profile, async (port) => {
    assert.equal((await get(port, "/health")).status, 200);
    assert.equal((await get(port, "/nope")).status, 404);
  });
});

await test("paired mode refuses raw token reads and authenticates a configured pull peer", async () => {
  const port=await freePort();
  (globalThis as {__vscodeConfig?:unknown}).__vscodeConfig={m365copilot:{"tokenServer.ports":[port]}};
  const {pairedExchange,pairedHttpTransport}=await import("@m365copilot/core");
  const caller={localId:"server-pull",remoteId:"vscode-pull",localRole:"server",remoteRole:"vscode",keyHex:"ab".repeat(32)} as const;
  const receiver={localId:caller.remoteId,remoteId:caller.localId,localRole:caller.remoteRole,remoteRole:caller.localRole,keyHex:caller.keyHex};
  const server=new TokenAutoRefreshServer(fakeStore(profile),undefined,undefined,[receiver]);
  server.start();
  try{
    await new Promise(r=>setTimeout(r,150));
    const raw=await get(port,"/token");
    assert.equal(raw.status,403);
    assert.equal(raw.body.includes(profile.accessToken),false);
    const result=JSON.parse(await pairedExchange(caller,"pull","",pairedHttpTransport(port)));
    assert.equal(result.accessToken,profile.accessToken);
    await assert.rejects(()=>pairedExchange({...caller,keyHex:"cd".repeat(32)},"pull","",pairedHttpTransport(port)));
  }finally{server.dispose();delete (globalThis as {__vscodeConfig?:unknown}).__vscodeConfig;}
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
function delayedStore() {
  let persisted: string | undefined;
  let block: ReturnType<typeof deferred> | undefined;
  let entered: ReturnType<typeof deferred> | undefined;
  const storage = {
    get: async () => persisted,
    store: async (_key: string, value: string) => {
      const gate = block;
      block = undefined;
      if (gate) { entered?.resolve(); await gate.promise; }
      persisted = value;
    },
    delete: async () => { persisted = undefined; },
    onDidChange: () => ({ dispose() {} }),
  } as unknown as SecretStorage;
  return {
    store: new ProfileStore(storage),
    delayNext: () => { block = deferred(); entered = deferred(); return { gate: block, entered }; },
    persisted: () => persisted,
  };
}
await test("signout serialized after an in-flight profile push", async () => {
  const fixture = delayedStore();
  const { gate, entered } = fixture.delayNext();
  const pushed = fixture.store.setFromPaste(profile.accessToken);
  try {
    await entered.promise;
    const clear = fixture.store.clear();
    await Promise.resolve();
    gate.resolve();
    await Promise.all([pushed, clear]);
    assert.equal(fixture.persisted(), undefined);
    assert.equal(await fixture.store.get(), null);
  } finally { gate.resolve(); fixture.store.dispose(); }
});
await test("late rejection cannot overwrite a newer profile write", async () => {
  const fixture = delayedStore();
  const next = parsePastedProfile(fakeJwt({ ...claims, upn: "other@example.com" }));
  await fixture.store.set(profile);
  const { gate, entered } = fixture.delayNext();
  const rejection = fixture.store.markRejected(profile.accessToken);
  try {
    await entered.promise;
    const writing = fixture.store.set(next);
    // Let the new write race the old rejection's deferred persistence.
    await new Promise(r => setImmediate(r));
    gate.resolve();
    await Promise.all([writing, rejection]);
    assert.equal((await fixture.store.get())?.accessToken, next.accessToken);
    assert.equal(JSON.parse(fixture.persisted()!).accessToken, next.accessToken);
  } finally { gate.resolve(); fixture.store.dispose(); }
});

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("all tokenServer tests passed");
