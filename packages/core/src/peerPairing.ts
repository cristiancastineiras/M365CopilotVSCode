/**
 * Dormant, local, explicit peer-pairing protocol. No discovery response
 * authorizes token transport. Each pair needs a separately provisioned
 * random 256-bit key; never put this key in a profile or health response.
 * All secrets travel in authenticated ciphertext. A lost ACK is ambiguous.
 * Transport integration and independent security review are separate gates.
 */
export type PeerRole = "browser" | "userscript" | "vscode" | "server";
export type PairOperation = "push" | "pull" | "signout";
export interface PeerPair {
  readonly localId: string;
  readonly remoteId: string;
  readonly localRole: PeerRole;
  readonly remoteRole: PeerRole;
  readonly keyHex: string;
}
interface Challenge {
  readonly id: string;
  readonly sender: string;
  readonly recipient: string;
  readonly operation: PairOperation;
}
interface Envelope {
  readonly id: string;
  readonly nonce: string;
  readonly operation: PairOperation;
  readonly phase: "proof" | "transfer" | "ack";
  readonly iv: string;
  readonly ciphertext: string;
}
export interface PeerTransport {
  probe(challenge: Challenge): Promise<unknown>;
  transfer(envelope: Envelope): Promise<unknown>;
}
const MAX_PENDING = 64;
const TTL_MS = 30_000;
const MAX_BODY = 256 * 1024;
const text = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const fail = () => new Error("Explicit peer authentication failed.");
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
  return value as Record<string, unknown>;
}
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2,"0")).join("");
}
function bytes(value: unknown, length: number): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || value.length !== length * 2 || !/^[0-9a-f]+$/.test(value)) throw fail();
  return Uint8Array.from(value.match(/../g)!, part => Number.parseInt(part,16));
}
function random(length: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(length)));
}
const roles = new Set<PeerRole>(["browser","userscript","vscode","server"]);
function checkPair(pair: PeerPair): void {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(pair.localId) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(pair.remoteId) ||
      pair.localId === pair.remoteId || !roles.has(pair.localRole) ||
      !roles.has(pair.remoteRole) || !/^[0-9a-f]{64}$/.test(pair.keyHex)) throw fail();
}
function eligible(from: PeerRole, to: PeerRole, op: PairOperation): boolean {
  if (op === "pull") return from === "server" && to === "vscode";
  return (op === "push" || op === "signout") &&
    (from === "browser" || from === "userscript") && (to === "server" || to === "vscode");
}
async function cryptoKey(pair: PeerPair): Promise<CryptoKey> {
  checkPair(pair);
  return crypto.subtle.importKey("raw",bytes(pair.keyHex,32),"AES-GCM",false,["encrypt","decrypt"]);
}
function associated(pair: PeerPair, outgoing: boolean, envelope: Pick<Envelope,"id"|"nonce"|"operation"|"phase">): Uint8Array<ArrayBuffer> {
  const from = outgoing ? [pair.localId,pair.localRole] : [pair.remoteId,pair.remoteRole];
  const to = outgoing ? [pair.remoteId,pair.remoteRole] : [pair.localId,pair.localRole];
  return text.encode(JSON.stringify(["m365-pairing-v1",from,to,envelope.id,envelope.nonce,envelope.operation,envelope.phase]));
}
async function seal(pair: PeerPair, envelope: Omit<Envelope,"iv"|"ciphertext">, body: string): Promise<Envelope> {
  const encoded = text.encode(body);
  if (encoded.length > MAX_BODY) throw fail();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    {name:"AES-GCM",iv,additionalData:associated(pair,true,envelope),tagLength:128},
    await cryptoKey(pair),encoded);
  return {...envelope,iv:hex(iv),ciphertext:hex(new Uint8Array(ciphertext))};
}
function parseEnvelope(raw: unknown): Envelope {
  const e = record(raw);
  bytes(e.id,32); bytes(e.nonce,32); bytes(e.iv,12);
  if (!["push","pull","signout"].includes(String(e.operation)) ||
      !["proof","transfer","ack"].includes(String(e.phase)) ||
      typeof e.ciphertext !== "string" || e.ciphertext.length < 32 ||
      e.ciphertext.length > (MAX_BODY+16)*2 || e.ciphertext.length % 2) throw fail();
  bytes(e.ciphertext,e.ciphertext.length/2);
  return e as unknown as Envelope;
}
async function open(pair: PeerPair, envelope: Envelope): Promise<string> {
  try {
    return decoder.decode(await crypto.subtle.decrypt({
      name:"AES-GCM",iv:bytes(envelope.iv,12),additionalData:associated(pair,false,envelope),tagLength:128,
    },await cryptoKey(pair),bytes(envelope.ciphertext,envelope.ciphertext.length/2)));
  } catch { throw fail(); }
}

export async function pairedExchange(pair: PeerPair | null, op: PairOperation, body: string, transport: PeerTransport): Promise<string> {
  if (!pair) throw fail();
  checkPair(pair);
  if (!eligible(pair.localRole,pair.remoteRole,op)) throw fail();
  const id = random(32);
  const probeStarted = Date.now();
  const proof = parseEnvelope(await transport.probe({id,sender:pair.localId,recipient:pair.remoteId,operation:op}));
  if (proof.id !== id || proof.operation !== op || proof.phase !== "proof" ||
      Date.now()-probeStarted > TTL_MS || await open(pair,proof) !== "recipient-confirmed") throw fail();
  // No credential payload is constructed or sent until the configured
  // recipient has demonstrated possession of the explicit pairing key.
  const request = await seal(pair,{id,nonce:proof.nonce,operation:op,phase:"transfer"},body);
  try {
    const ack = parseEnvelope(await transport.transfer(request));
    if (ack.id !== id || ack.nonce !== proof.nonce || ack.phase !== "ack" || ack.operation !== op) throw fail();
    return await open(pair,ack);
  } catch {
    throw new Error("Peer delivery confirmation missing; outcome unknown. Do not replay.");
  }
}

export class PairedReceiver {
  private readonly pending = new Map<string,{nonce:string; operation:PairOperation; expires:number}>();
  private readonly pair: PeerPair;
  private readonly apply: (op:PairOperation,body:string)=>Promise<string>;
  private revoked = false;
  constructor(pair: PeerPair, apply: (op:PairOperation,body:string)=>Promise<string>) {
    this.pair = {...pair};
    this.apply = apply;
    checkPair(pair);
  }
  async probe(raw: unknown): Promise<Envelope> {
    if (this.revoked) throw fail();
    const c = record(raw);
    bytes(c.id,32);
    if (c.sender !== this.pair.remoteId || c.recipient !== this.pair.localId ||
        typeof c.operation !== "string" ||
        !eligible(this.pair.remoteRole,this.pair.localRole,c.operation as PairOperation)) throw fail();
    const id = c.id as string;
    const operation = c.operation as PairOperation;
    const now = Date.now();
    for (const [key,value] of this.pending) if (value.expires <= now) this.pending.delete(key);
    if (this.pending.has(id) || this.pending.size >= MAX_PENDING) throw fail();
    const nonce = random(32);
    this.pending.set(id,{nonce,operation,expires:now+TTL_MS});
    return seal(this.pair,{id,nonce,operation,phase:"proof"},"recipient-confirmed");
  }
  async transfer(raw: unknown): Promise<Envelope> {
    if (this.revoked) throw fail();
    const e = parseEnvelope(raw);
    const pending = this.pending.get(e.id);
    if (!pending || pending.expires <= Date.now() || pending.nonce !== e.nonce ||
        pending.operation !== e.operation || e.phase !== "transfer") throw fail();
    const body = await open(this.pair,e);
    // Race-safe single-use consumption AFTER authentication, BEFORE effect.
    if (this.pending.get(e.id) !== pending || pending.expires <= Date.now()) throw fail();
    this.pending.delete(e.id);
    const result = await this.apply(e.operation,body);
    return seal(this.pair,{id:e.id,nonce:e.nonce,operation:e.operation,phase:"ack"},result);
  }
  revoke(): void { this.revoked = true; this.pending.clear(); }
}

/** Bounded router for a separately provisioned set of receiver peers. */
export class PairedRouter {
  private readonly peers = new Map<string,PairedReceiver>();
  private readonly requests = new Map<string,{peer:PairedReceiver;expires:number}>();
  private revoked = false;
  constructor(pairs: readonly PeerPair[], apply:(op:PairOperation,body:string,pair:Readonly<PeerPair>)=>Promise<string>) {
    if (pairs.length > 16) throw fail();
    const keys = new Set<string>();
    for (const config of pairs) {
      checkPair(config);
      const pair = Object.freeze({...config});
      const id = JSON.stringify([pair.remoteId,pair.localId]);
      if (this.peers.has(id) || keys.has(pair.keyHex)) throw fail();
      keys.add(pair.keyHex);
      this.peers.set(id,new PairedReceiver(pair,(op,body)=>apply(op,body,pair)));
    }
  }
  async handle(path:string, raw:unknown): Promise<Envelope> {
    if (this.revoked) throw fail();
    const value=record(raw);
    bytes(value.id,32);
    const id=value.id as string;
    const now=Date.now();
    for(const [key,entry] of this.requests) if(entry.expires<=now)this.requests.delete(key);
    if(path==="/pair/probe"){
      const peer=this.peers.get(JSON.stringify([value.sender,value.recipient]));
      if(!peer||this.requests.has(id)||this.requests.size>=MAX_PENDING)throw fail();
      const entry={peer,expires:now+TTL_MS};
      this.requests.set(id,entry);
      try {return await peer.probe(value);}
      catch {if(this.requests.get(id)===entry)this.requests.delete(id);throw fail();}
    }
    if(path==="/pair/transfer"){
      const entry=this.requests.get(id);
      if(!entry)throw fail();
      this.requests.delete(id);
      return entry.peer.transfer(value);
    }
    throw fail();
  }
  revoke():void {
    this.revoked=true;this.requests.clear();
    for(const peer of this.peers.values())peer.revoke();
  }
}

/** Fixed loopback endpoint, no redirects, no browser credential forwarding. */
export function pairedHttpTransport(port:number, fetchImpl:typeof fetch=fetch):PeerTransport {
  if(!Number.isInteger(port)||port<1||port>65535)throw fail();
  const request=async(path:"/pair/probe"|"/pair/transfer",body:unknown):Promise<unknown>=>{
    const url=`http://127.0.0.1:${port}${path}`;
    const result=await fetchImpl(url,{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
      redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(TTL_MS),
    });
    if(!result.ok||result.redirected||result.url!==url||!result.body)throw fail();
    // The paired envelope is hex-encoded. Bound before buffering, including
    // for an untrusted local listener with a lying Content-Length header.
    const reader=result.body.getReader();
    let count=0;
    const parts:Uint8Array[]=[];
    try{
      for(;;){
        const chunk=await reader.read();
        if(chunk.done)break;
        count+=chunk.value.length;
        if(count>(MAX_BODY+16)*2+2048){await reader.cancel();throw fail();}
        parts.push(chunk.value);
      }
      const all=new Uint8Array(count);
      let cursor=0;
      for(const part of parts){all.set(part,cursor);cursor+=part.length;}
      return JSON.parse(decoder.decode(all));
    }finally{reader.releaseLock();}
  };
  return {probe:c=>request("/pair/probe",c),transfer:e=>request("/pair/transfer",e)};
}

/** No ambient pairing. Configuration must be supplied explicitly and must
 * not be logged, returned or included in the token/profile settings payload. */
function explicitPair(raw:unknown,localRole:PeerRole):PeerPair {
  const value=record(raw);
  const pair:PeerPair={
    localId:typeof value.localId==="string"?value.localId:"",
    remoteId:typeof value.remoteId==="string"?value.remoteId:"",
    localRole:value.localRole as PeerRole,remoteRole:value.remoteRole as PeerRole,
    keyHex:typeof value.keyHex==="string"?value.keyHex:"",
  };
  checkPair(pair);
  if(pair.localRole!==localRole)throw fail();
  return pair;
}
function configArray(raw:string|undefined):unknown[]{
  if(!raw)return [];
  try{
    const value:unknown=JSON.parse(raw);
    if(!Array.isArray(value)||value.length>16)throw fail();
    return value;
  }catch{throw new Error("Invalid explicit peer pairing configuration.");}
}
function distinctPairs(pairs:readonly PeerPair[]):void{
  const identities=new Set<string>(), keys=new Set<string>();
  for(const pair of pairs){
    const identity=JSON.stringify([pair.localId,pair.remoteId]);
    if(identities.has(identity)||keys.has(pair.keyHex))throw fail();
    identities.add(identity);keys.add(pair.keyHex);
  }
}
export function parseExplicitPeerPairs(raw:string|undefined,localRole:PeerRole):PeerPair[]{
  const pairs=configArray(raw).map(value=>explicitPair(value,localRole));
  distinctPairs(pairs);return pairs;
}
export function parseExplicitPeerEndpoints(raw:string|undefined,localRole:PeerRole):{port:number;pair:PeerPair}[]{
  const ports=new Set<number>();
  const peers=configArray(raw).map(value=>{
    const endpoint=record(value);
    const port=endpoint.port;
    if(typeof port!=="number"||!Number.isInteger(port)||port<1||port>65535||ports.has(port))throw fail();
    ports.add(port);
    return {port,pair:explicitPair(endpoint.pair,localRole)};
  });
  distinctPairs(peers.map(peer=>peer.pair));return peers;
}
