import assert from "node:assert/strict";
import { PairedReceiver, pairedExchange, type PeerPair, type PeerTransport } from "../src/peerPairing.ts";

const key = "ab".repeat(32);
const sender: PeerPair = { localId:"browser-1", remoteId:"server-1", localRole:"browser", remoteRole:"server", keyHex:key };
const receiverPair: PeerPair = { localId:sender.remoteId, remoteId:sender.localId, localRole:sender.remoteRole, remoteRole:sender.localRole, keyHex:key };
let writes = 0;
const receiver = new PairedReceiver(receiverPair, async (op, body) => {
  writes++;
  assert.equal(op, "push");
  assert.equal(body, "SYNTHETIC_TOKEN");
  return "applied";
});
let transfers = 0;
let captured: unknown;
const transport: PeerTransport = {
  probe: challenge => receiver.probe(challenge),
  transfer: async envelope => {
    transfers++;
    captured = envelope;
    assert.equal(JSON.stringify(envelope).includes("SYNTHETIC_TOKEN"),false);
    return receiver.transfer(envelope);
  },
};
assert.equal(await pairedExchange(sender, "push", "SYNTHETIC_TOKEN", transport), "applied");
assert.equal(writes, 1);
assert.equal(transfers, 1);
await assert.rejects(() => receiver.transfer(captured));
assert.equal(writes, 1, "replayed ciphertext has no effect");
await assert.rejects(() => pairedExchange({...sender,keyHex:"cd".repeat(32)}, "push", "SYNTHETIC_TOKEN", transport));
assert.equal(transfers, 1, "wrong key cannot send credential material");
await assert.rejects(() => pairedExchange({...sender,remoteRole:"vscode"}, "push", "SYNTHETIC_TOKEN", transport));
assert.equal(transfers, 1, "wrong role cannot send credential material");
await assert.rejects(() => pairedExchange(null, "push", "SYNTHETIC_TOKEN", transport));
assert.equal(transfers, 1, "no explicit pair cannot send");
const noAck: PeerTransport = {probe: transport.probe, transfer: async envelope => { await receiver.transfer(envelope); return {}; }};
await assert.rejects(() => pairedExchange(sender,"push","SYNTHETIC_TOKEN",noAck), /confirmation/i);
assert.equal(writes, 2, "lost ACK is unknown and must not be resent");
const fake: PeerTransport = {probe: async () => ({ status:"ok", service:"m365-copilot-server" }), transfer: async () => {transfers++;return {}}};
await assert.rejects(() => pairedExchange(sender,"push","SYNTHETIC_TOKEN",fake));
assert.equal(transfers,1, "health-only impostor gets no credential payload");
console.log("peer pairing synthetic invariants passed");

const puller: PeerPair = {localId:"server-2",remoteId:"vscode-2",localRole:"server",remoteRole:"vscode",keyHex:"ef".repeat(32)};
const pullSource = new PairedReceiver({localId:puller.remoteId,remoteId:puller.localId,localRole:puller.remoteRole,remoteRole:puller.localRole,keyHex:puller.keyHex},async (op,body) => {
  assert.equal(op,"pull");assert.equal(body,"");
  return "SYNTHETIC_PULL_TOKEN";
});
const pullTransport: PeerTransport = {probe: c => pullSource.probe(c), transfer: async e => {
  const ack = await pullSource.transfer(e);
  assert.equal(JSON.stringify(ack).includes("SYNTHETIC_PULL_TOKEN"),false);
  return ack;
}};
assert.equal(await pairedExchange(puller,"pull","",pullTransport),"SYNTHETIC_PULL_TOKEN");
pullSource.revoke();
await assert.rejects(() => pairedExchange(puller,"pull","",pullTransport));
const revokedBeforeTransfer = new PairedReceiver(receiverPair, async () => {throw new Error("revoked pair executed");});
await assert.rejects(() => pairedExchange(sender,"push","SYNTHETIC_TOKEN",{
  probe: async challenge => {
    const result = await revokedBeforeTransfer.probe(challenge);
    revokedBeforeTransfer.revoke();
    return result;
  },
  transfer: envelope => revokedBeforeTransfer.transfer(envelope),
}), /confirmation/i);


import {createServer} from "node:http";
import {PairedRouter, pairedHttpTransport} from "../src/peerPairing.ts";
let localEffects = 0;
const router = new PairedRouter([receiverPair], async (_op,body) => {
  assert.equal(body,"SYNTHETIC_HTTP_TOKEN");
  localEffects++;
  return "accepted";
});
const server = createServer(async (req,res) => {
  try {
    const chunks:Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const result = await router.handle(req.url!,data);
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(result));
  } catch { res.writeHead(403).end("{}"); }
});
await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
try {
  const port=(server.address() as {port:number}).port;
  assert.equal(await pairedExchange(sender,"push","SYNTHETIC_HTTP_TOKEN",pairedHttpTransport(port)),"accepted");
  assert.equal(localEffects,1);
  await assert.rejects(()=>pairedExchange({...sender,keyHex:"12".repeat(32)},"push","SYNTHETIC_HTTP_TOKEN",pairedHttpTransport(port)));
  assert.equal(localEffects,1);
  let redirected=0;
  const destination=createServer((_req,res)=>{redirected++;res.end("{}");});
  const redirect=createServer((_req,res)=>res.writeHead(302,{location:"http://127.0.0.1:"+(destination.address() as {port:number}).port+"/pair/probe"}).end());
  await new Promise<void>(r=>destination.listen(0,"127.0.0.1",r));
  await new Promise<void>(r=>redirect.listen(0,"127.0.0.1",r));
  try {
    await assert.rejects(()=>pairedExchange(sender,"push","SYNTHETIC_HTTP_TOKEN",pairedHttpTransport((redirect.address() as {port:number}).port)));
    assert.equal(redirected,0);
  } finally {await new Promise<void>(r=>redirect.close(()=>r()));await new Promise<void>(r=>destination.close(()=>r()));}
} finally {await new Promise<void>(r=>server.close(()=>r()));}

import {parseExplicitPeerPairs,parseExplicitPeerEndpoints} from "../src/peerPairing.ts";
assert.deepEqual(parseExplicitPeerPairs(undefined,"server"),[]);
assert.deepEqual(parseExplicitPeerEndpoints(undefined,"server"),[]);
assert.deepEqual(parseExplicitPeerPairs(JSON.stringify([receiverPair]),"server"),[receiverPair]);
assert.throws(()=>parseExplicitPeerPairs(JSON.stringify([receiverPair]),"vscode"));
assert.throws(()=>parseExplicitPeerPairs(JSON.stringify([receiverPair,{...receiverPair,remoteId:"another"}]),"server"));
assert.deepEqual(parseExplicitPeerEndpoints(JSON.stringify([{port:51827,pair:puller}]),"server"),[{port:51827,pair:puller}]);
assert.throws(()=>parseExplicitPeerEndpoints(JSON.stringify([{port:0,pair:puller}]),"server"));
