import assert from "node:assert/strict";
import {PairingJournal, hash, orderedPayload, type PairingState, type PairingStorage} from "../utils/pairingJournal.ts";
import type {PairedReceiverEndpoint} from "../utils/receiver.ts";

const peer:PairedReceiverEndpoint={port:51829,pair:{localId:"browser-1",remoteId:"server-1",localRole:"browser",remoteRole:"server",keyHex:"ab".repeat(32)}};
const newPeer:PairedReceiverEndpoint={port:51829,pair:{...peer.pair,localId:"browser-2",remoteId:"server-2",keyHex:"cd".repeat(32)}};
const a=await hash("synthetic token A");
const b=await hash("synthetic token B");
const c=await hash("synthetic token C");
let raw:unknown=null;
const storage:PairingStorage={read:async()=>structuredClone(raw),write:async state=>{raw=structuredClone(state);}};
const open=()=>new PairingJournal(storage);
let journal=open();
await assert.rejects(journal.reservePush(a),/invalid or unavailable/);
assert.equal(raw,null,"missing state must never bootstrap itself");
await journal.provision(peer);
assert.equal((await journal.load())!.highwater,0);
const first=await journal.reservePush(a);
assert.equal(first.status,"ready");
if(first.status!=="ready")throw new Error("unreachable");
assert.equal((raw as PairingState).highwater,1);
assert.equal((raw as PairingState).tokenReceipts[a]!.status,"started");
assert.deepEqual(JSON.parse(orderedPayload(first.reservation,'{"test":true}')),{version:2,sequence:1,payload:'{"test":true}'});
// Crash before transfer, or lost ACK after transfer: reopening never
// reserves/replays the same token. A fresh token may advance the highwater.
journal=open();
assert.equal((await journal.reservePush(a)).status,"held");
const second=await journal.reservePush(b);
assert.equal(second.status,"ready");
if(second.status!=="ready")throw new Error("unreachable");
assert.equal(second.reservation.sequence,2);
await journal.record(second.reservation,"push","confirmed",b);
assert.equal((await open().reservePush(b)).status,"confirmed");
// Signout intent is persistent before the caller can clear a profile.
const stop=await open().reserveSignout();
assert.equal(stop.status,"ready");
if(stop.status!=="ready")throw new Error("unreachable");
assert.equal(stop.reservation.sequence,3);
assert.equal((raw as PairingState).signout?.status,"started");
journal=open();
assert.equal((await journal.reservePush(c)).status,"held");
assert.equal((await journal.reserveSignout()).status,"held");
await journal.record(stop.reservation,"signout","unknown");
assert.equal((await open().reservePush(c)).status,"held");
assert.equal((await open().reserveSignout()).status,"held");
await assert.rejects(journal.provision({...peer,pair:{...peer.pair,localId:"new-id",remoteId:"new-other"}}),/invalid or unavailable/);
await assert.rejects(journal.provision({...newPeer,pair:{...newPeer.pair,remoteId:peer.pair.remoteId}}),/invalid or unavailable/);
await journal.provision(newPeer);
assert.equal((await journal.load())?.highwater,0);
await assert.rejects(journal.provision(peer),/invalid or unavailable/,"retired key cannot be reused");
const restart=await open().reservePush(c);
assert.equal(restart.status,"ready");
if(restart.status!=="ready")throw new Error("unreachable");
await journal.record(restart.reservation,"push","confirmed",c);
const confirmedStop=await journal.reserveSignout();
assert.equal(confirmedStop.status,"ready");
if(confirmedStop.status!=="ready")throw new Error("unreachable");
await journal.record(confirmedStop.reservation,"signout","confirmed");
assert.equal((await open().reservePush(c)).status,"held","pre-signout token cannot claim a new sync");
const post=await open().reservePush(a);
assert.equal(post.status,"ready");
if(post.status!=="ready")throw new Error("unreachable");
assert.equal(post.reservation.sequence,3);
await assert.rejects(journal.record(restart.reservation,"push","confirmed",c),/invalid or unavailable/,"late ACK cannot rewrite a newer state");
// Missing/corrupt fields, highwater rollback, and key mismatch all fail closed.
const good=structuredClone(raw) as PairingState;
const missingOld={...good.tokenReceipts};
delete missingOld[c];
for(const corrupt of [
  {...good,highwater:undefined},
  {...good,highwater:1},
  {...good,tokenReceipts:undefined},
  {...good,tokenReceipts:missingOld},
  {...good,priorSignouts:undefined},
  {...good,signout:undefined},
  {...good,fingerprint:"ee".repeat(32)},
  {...good,tokenReceipts:{...good.tokenReceipts,[b]:{sequence:good.highwater,status:"invalid"}}},
]){
  raw=corrupt;
  await assert.rejects(open().reservePush(b),/invalid or unavailable/);
  await assert.rejects(open().reserveSignout(),/invalid or unavailable/);
}
raw=good;
const noWrite:PairingStorage={read:async()=>structuredClone(raw),write:async()=>{}};
await assert.rejects(new PairingJournal(noWrite).reservePush(b),/invalid or unavailable/,"no send if persistence cannot be verified");
assert.deepEqual(raw,good);
const failedWrite:PairingStorage={read:async()=>structuredClone(raw),write:async()=>{throw new Error("disk failed");}};
await assert.rejects(new PairingJournal(failedWrite).reserveSignout(),/disk failed/);
assert.deepEqual(raw,good);
// Exercise the actual encrypted sender against a synthetic highwater
// receiver. A delayed older transfer after confirmed sign-out is rejected
// even though its ciphertext authenticates with the still-configured key.
const {PairedReceiver,pairedExchange}=await import("@m365copilot/core");
const {postPairedReceivers}=await import("../utils/receiver.ts");
let pairRaw:unknown=null;
const route=new PairingJournal({read:async()=>structuredClone(pairRaw),write:async state=>{pairRaw=structuredClone(state);}});
await route.provision(peer);
const delayed=await route.reservePush(a);
const revoke=await route.reserveSignout();
assert.equal(delayed.status,"ready");
assert.equal(revoke.status,"ready");
if(delayed.status!=="ready"||revoke.status!=="ready")throw new Error("unreachable");
let receiverHighwater=0;
let effects:string[]=[];
const receiver=new PairedReceiver({localId:peer.pair.remoteId,remoteId:peer.pair.localId,localRole:"server",remoteRole:"browser",keyHex:peer.pair.keyHex},async(op,plaintext)=>{
  const wrapper=JSON.parse(plaintext);
  assert.equal(wrapper.version,2);
  assert.equal(typeof wrapper.payload,"string");
  if(wrapper.sequence<=receiverHighwater) return JSON.stringify({status:409,body:{success:false}});
  receiverHighwater=wrapper.sequence;
  effects.push(op);
  return JSON.stringify({status:200,body:{success:true}});
});
const exchange:Parameters<typeof postPairedReceivers>[3]=async(pair,op,payload)=>pairedExchange(pair,op,payload,{
  probe:challenge=>receiver.probe(challenge),
  transfer:envelope=>{
    assert.equal(JSON.stringify(envelope).includes("synthetic key or token"),false);
    return receiver.transfer(envelope);
  },
});
assert.equal((await postPairedReceivers([peer],"signout",orderedPayload(revoke.reservation,'{"id":"synthetic"}'),exchange))[0]?.status,"confirmed");
await route.record(revoke.reservation,"signout","confirmed");
assert.equal((await postPairedReceivers([peer],"push",orderedPayload(delayed.reservation,'{"accessToken":"synthetic key or token"}'),exchange))[0]?.status,"rejected");
assert.deepEqual(effects,["signout"]);
assert.equal((await route.reservePush(a)).status,"held");
// Exercise the real storage adapter with a synthetic service-worker API.
const {securePairingStorage,clearCurrentProfileVerified}=await import("../utils/storage.ts");
const globals=globalThis as unknown as {chrome?:unknown};
const originalChrome=globals.chrome;
let mockValues:Record<string,unknown>={};
let trusted=false;
globals.chrome={runtime:{id:"synthetic"},storage:{local:{
  get:async (keys:string|string[])=>Object.fromEntries((Array.isArray(keys)?keys:[keys])
    .filter(key=>Object.hasOwn(mockValues,key)).map(key=>[key,structuredClone(mockValues[key])])),
  set:async (values:Record<string,unknown>)=>{mockValues={...mockValues,...structuredClone(values)};},
  setAccessLevel:async ({accessLevel}:{accessLevel:string})=>{assert.equal(accessLevel,"TRUSTED_CONTEXTS");trusted=true;},
}}};
try {
  const persisted=new PairingJournal(securePairingStorage);
  assert.equal(await persisted.load(),null);
  await persisted.provision(peer);
  assert.equal(trusted,true);
  assert.equal(mockValues.explicitServerPairingV2Provisioned,true);
  delete mockValues.explicitServerPairingV2;
  await assert.rejects(new PairingJournal(securePairingStorage).load(),/Secure pairing read failed/);
  await assert.rejects(new PairingJournal(securePairingStorage).reserveSignout(),/Secure pairing read failed/);
  await clearCurrentProfileVerified();
  assert.equal(mockValues.currentProfile,null);
} finally {globals.chrome=originalChrome;}
console.log("Durable server pairing tests passed: provision, identity/key rotation, restart, sequence, lost ACK, signout intent, stale receipt, corrupt or lost persistence.");
