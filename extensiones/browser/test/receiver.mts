/**
 * Tests del cliente multi-puerto del receptor local (utils/receiver.ts).
 *
 * Run: node --experimental-strip-types test/receiver.mts
 */
import assert from "node:assert/strict";

import { fetchReceiver, postToAllReceivers, receiverBaseUrls } from "../utils/receiver.ts";

console.log("receiver.ts");

// receiverBaseUrls conserva el orden y usa localhost.
assert.deepEqual(receiverBaseUrls([51827, 51829]), [
  "http://localhost:51827",
  "http://localhost:51829",
]);
console.log("  ✓ receiverBaseUrls: orden y host");

const realFetch = globalThis.fetch;

// fetchReceiver devuelve la primera respuesta HTTP, aunque sea un error HTTP:
// un 400 del servidor es una respuesta, no un puerto caído.
{
  const calls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    calls.push(String(url));
    if (String(url).includes(":51827")) throw new Error("connection refused");
    return new Response("{}", { status: 400 });
  }) as typeof fetch;
  const res = await fetchReceiver([51827, 51829], "/health", { method: "GET" });
  assert.equal(res?.status, 400);
  assert.deepEqual(calls, ["http://localhost:51827/health", "http://localhost:51829/health"]);
  console.log("  ✓ fetchReceiver: salta puertos caídos, devuelve el primer HTTP");
}

// Si ningún puerto responde, devuelve null (VS Code cerrado).
{
  globalThis.fetch = (async () => {
    throw new Error("connection refused");
  }) as typeof fetch;
  const res = await fetchReceiver([51827, 51829], "/token", { method: "POST" });
  assert.equal(res, null);
  console.log("  ✓ fetchReceiver: null si ningún receptor responde");
}

// postToAllReceivers: el POST llega a TODOS los puertos, y se devuelve la
// primera respuesta 2xx (o la primera respuesta si ninguna fue 2xx).
{
  const calls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    calls.push(String(url));
    if (String(url).includes(":51827")) throw new Error("connection refused");
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const res = await postToAllReceivers([51827, 51829, 51830], "/token", { method: "POST" });
  assert.equal(res?.status, 200);
  assert.equal(calls.length, 3);
  assert.ok(calls.includes("http://localhost:51830/token"));
  console.log("  ✓ postToAllReceivers: fan-out a todos los puertos");
}

// Si todos caen, null; si ninguno dio 2xx pero uno respondió 400, se informa el 400.
{
  globalThis.fetch = (async () => new Response("{}", { status: 400 })) as typeof fetch;
  const res = await postToAllReceivers([51827, 51829], "/token", { method: "POST" });
  assert.equal(res?.status, 400);
  globalThis.fetch = (async () => { throw new Error("down"); }) as typeof fetch;
  assert.equal(await postToAllReceivers([51827], "/token", { method: "POST" }), null);
  console.log("  ✓ postToAllReceivers: 400 visible, todo caído -> null");
}

globalThis.fetch = realFetch;
console.log("\nAll tests passed.");

const {postPairedReceivers}=await import("../utils/receiver.ts");
const peer={localId:"browser",remoteId:"server",localRole:"browser",remoteRole:"server",keyHex:"aa".repeat(32)} as const;
let dispatched=0;
const receipts=await postPairedReceivers([{port:51829,pair:peer},{port:51827,pair:{...peer,remoteId:"vscode",remoteRole:"vscode",keyHex:"bb".repeat(32)}}],"push","synthetic",
  async(pair,op,body)=>{dispatched++;assert.equal(op,"push");assert.equal(body,"synthetic");if(pair.remoteId==="vscode")throw new Error("Peer delivery confirmation missing; outcome unknown. Do not replay.");return JSON.stringify({status:200,body:{success:true}});});
assert.equal(dispatched,2);
assert.deepEqual(receipts.map(r=>r.status),["confirmed","unknown"]);
assert.deepEqual(await postPairedReceivers([],"push","synthetic",async()=>{throw new Error("unpaired send");}),[]);
console.log("paired fanout retains individual acknowledgements");

const { CredentialDeliveryFence } = await import("../utils/receiver.ts");
const fence = new CredentialDeliveryFence();
const ordered: string[] = [];
let release!: () => void;
const gate = new Promise<void>(resolve => { release = resolve; });
const pushing = fence.send(async () => { ordered.push("push started"); await gate; ordered.push("push settled"); return true; });
await Promise.resolve();
const resetting = fence.reset(async () => { ordered.push("signout"); });
assert.equal(await fence.send(async () => { ordered.push("unexpected"); return true; }), false);
assert.deepEqual(ordered, ["push started"]);
release();
await Promise.all([pushing, resetting]);
assert.deepEqual(ordered, ["push started", "push settled", "signout"]);
console.log("credential delivery fence orders in-flight push before reset");
const captureEvents: string[] = [];
let releaseCapture!: () => void;
const captureGate = new Promise<void>(resolve => { releaseCapture = resolve; });
const capturing = fence.capture(async () => {
  captureEvents.push("capture started");
  await captureGate;
  captureEvents.push("capture settled");
  assert.equal(await fence.send(async () => { captureEvents.push("unexpected push"); return true; }), false);
});
await Promise.resolve();
const captureReset = fence.reset(async () => { captureEvents.push("signout"); });
await fence.capture(async () => { captureEvents.push("unexpected capture"); });
assert.deepEqual(captureEvents, ["capture started"]);
releaseCapture();
await Promise.all([capturing, captureReset]);
assert.deepEqual(captureEvents, ["capture started", "capture settled", "signout"]);
console.log("credential delivery fence rejects captures and waits for admitted capture before reset");
