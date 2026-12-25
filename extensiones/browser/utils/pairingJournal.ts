import type { PairedReceiverEndpoint, PairDeliveryStatus } from "./receiver";

type Status = PairDeliveryStatus | "started";
interface Receipt { readonly sequence: number; readonly status: Status }
export interface PairingState {
  readonly version: 2;
  readonly peer: PairedReceiverEndpoint;
  readonly fingerprint: string;
  readonly highwater: number;
  readonly captureCutoff: number;
  readonly tokenReceipts: Record<string, Receipt>;
  readonly signout: Receipt | null;
  readonly priorSignouts: Receipt[];
  readonly retired: string[];
}
export interface PairingStorage {
  read(): Promise<unknown>;
  write(state: PairingState): Promise<void>;
}
export type Reservation = { peer: PairedReceiverEndpoint; fingerprint: string; sequence: number };
const HEX = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_RECEIPTS = 8192;
const MAX_RETIRED = 256;
const statuses = new Set(["started", "confirmed", "rejected", "unknown"]);
const fail = () => new Error("Secure server pairing state invalid or unavailable. Repair with a fresh explicit pair; no automatic replay.");
function obj(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function exact(keys: readonly string[], value: Record<string, unknown>): boolean {
  return Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k));
}
function sequence(value: unknown, allowZero = false): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= (allowZero ? 0 : 1);
}
function validCutoff(value: unknown): value is number {
  return sequence(value,true);
}
/** Timestamp freshness only, never identity/authentication evidence. */
function freshCapture(capturedAt: unknown, cutoff: number, now = Date.now()): boolean {
  if (typeof capturedAt !== "string" || !validCutoff(cutoff)) return false;
  const captured = Date.parse(capturedAt);
  return Number.isSafeInteger(captured) && captured > cutoff && captured <= now &&
    new Date(captured).toISOString() === capturedAt;
}
function validReceipt(value: unknown): value is Receipt {
  return obj(value) && exact(["sequence","status"],value) && sequence(value.sequence) &&
    typeof value.status === "string" && statuses.has(value.status);
}
export function validServerPeer(peer: unknown): peer is PairedReceiverEndpoint {
  if (!obj(peer) || !exact(["port","pair"],peer) || typeof peer.port !== "number" ||
      !Number.isInteger(peer.port) || peer.port < 1024 || peer.port > 65535 || !obj(peer.pair)) return false;
  const pair = peer.pair;
  return exact(["localId","remoteId","localRole","remoteRole","keyHex"],pair) &&
    pair.localRole === "browser" && pair.remoteRole === "server" &&
    typeof pair.localId === "string" && ID.test(pair.localId) &&
    typeof pair.remoteId === "string" && ID.test(pair.remoteId) && pair.localId !== pair.remoteId &&
    typeof pair.keyHex === "string" && HEX.test(pair.keyHex);
}
export async function hash(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2,"0")).join("");
}
export async function pairFingerprint(peer: PairedReceiverEndpoint): Promise<string> {
  if (!validServerPeer(peer)) throw fail();
  // Address, identity, roles, key are all bound. Key reuse is forbidden even
  // if IDs/port change; the separate key digest is stored only for that check.
  const p = peer.pair;
  return hash(JSON.stringify([peer.port, p.localId, p.remoteId, p.localRole, p.remoteRole,p.keyHex]));
}
const keyFingerprint = (peer: PairedReceiverEndpoint) => hash("m365-browser-key-v2:" + peer.pair.keyHex);
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "["+value.map(canonical).join(",")+"]";
  if (obj(value)) return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonical(value[k])).join(",")+"}";
  return JSON.stringify(value);
}
async function validated(raw: unknown): Promise<PairingState> {
  if (!obj(raw) || !exact(["version","peer","fingerprint","highwater","captureCutoff","tokenReceipts","signout","priorSignouts","retired"],raw) ||
      raw.version !== 2 || !validServerPeer(raw.peer) ||
      typeof raw.fingerprint !== "string" || raw.fingerprint !== await pairFingerprint(raw.peer) ||
      !sequence(raw.highwater,true) || !validCutoff(raw.captureCutoff) || !obj(raw.tokenReceipts) ||
      !Array.isArray(raw.retired) || raw.retired.length > MAX_RETIRED ||
      raw.retired.some(r=>typeof r!=="string"||!HEX.test(r)) ||
      new Set(raw.retired).size !== raw.retired.length || raw.retired.includes(await keyFingerprint(raw.peer))) throw fail();
  let maximum = 0;
  const used = new Set<number>();
  const receipts = Object.entries(raw.tokenReceipts);
  if (!Array.isArray(raw.priorSignouts) ||
      receipts.length + raw.priorSignouts.length + (raw.signout === null ? 0 : 1) > MAX_RECEIPTS ||
      (raw.signout !== null && (!validReceipt(raw.signout) || raw.captureCutoff === 0)) ||
      (raw.signout === null && raw.priorSignouts.length !== 0)) throw fail();
  for (const [token, receipt] of receipts) {
    if (!HEX.test(token) || !validReceipt(receipt) || used.has(receipt.sequence)) throw fail();
    used.add(receipt.sequence);
    maximum = Math.max(maximum, receipt.sequence);
  }
  let previousSignout = 0;
  for (const receipt of raw.priorSignouts) {
    if (!validReceipt(receipt) || receipt.status !== "confirmed" || used.has(receipt.sequence) ||
        receipt.sequence <= previousSignout) throw fail();
    used.add(receipt.sequence);
    maximum = Math.max(maximum,receipt.sequence);
    previousSignout = receipt.sequence;
  }
  if (raw.signout !== null) {
    const receipt = raw.signout as Receipt;
    if (used.has(receipt.sequence) || receipt.sequence <= previousSignout) throw fail();
    used.add(receipt.sequence);
    maximum = Math.max(maximum,receipt.sequence);
  }
  // Every allocated sequence must have a journal entry; a missing OLD
  // receipt cannot make its token eligible for an accidental replay.
  if (maximum !== raw.highwater || used.size !== raw.highwater) throw fail();
  return raw as unknown as PairingState;
}
export class PairingJournal {
  private readonly storage: PairingStorage;
  constructor(storage: PairingStorage) { this.storage = storage; }
  async load(): Promise<PairingState | null> {
    const raw = await this.storage.read();
    return raw === null ? null : validated(raw);
  }
  private async persist(state: PairingState): Promise<void> {
    await validated(state);
    await this.storage.write(state);
    const stored = await this.load();
    if (!stored || canonical(stored) !== canonical(state)) throw fail();
  }
  /** Explicit owner provisioning only. Never invoked by sync or reset. */
  async provision(peer: PairedReceiverEndpoint): Promise<void> {
    if (!validServerPeer(peer)) throw fail();
    const prior = await this.load();
    const fingerprint = await pairFingerprint(peer);
    const key = await keyFingerprint(peer);
    let retired = prior?.retired ?? [];
    if (prior) {
      const oldKey = await keyFingerprint(prior.peer);
      if (oldKey === key || prior.fingerprint === fingerprint || retired.includes(key) ||
          prior.peer.pair.localId === peer.pair.localId || prior.peer.pair.remoteId === peer.pair.remoteId ||
          retired.length >= MAX_RETIRED) throw fail();
      retired = [...retired,oldKey];
    }
    await this.persist({version:2,peer,fingerprint,highwater:0,captureCutoff:prior?.captureCutoff??0,tokenReceipts:{},signout:null,priorSignouts:[],retired});
  }
  private reservation(state: PairingState): Reservation {
    return {peer:state.peer,fingerprint:state.fingerprint,sequence:state.highwater};
  }
  async acceptsCapture(capturedAt: unknown, localCutoff = 0): Promise<boolean> {
    const state = await this.load();
    return validCutoff(localCutoff) && freshCapture(capturedAt, Math.max(state?.captureCutoff??0,localCutoff));
  }
  async reservePush(tokenHash: string, capturedAt: unknown, localCutoff = 0): Promise<{status:"confirmed"|"held"}|{status:"ready";reservation:Reservation}> {
    const state = await this.load();
    if (!state || !HEX.test(tokenHash) || !validCutoff(localCutoff)) throw fail();
    if (!freshCapture(capturedAt,Math.max(state.captureCutoff,localCutoff))) return {status:"held"};
    if (state.signout && state.signout.status !== "confirmed") return {status:"held"};
    const existing = state.tokenReceipts[tokenHash];
    if (existing) {
      // Only the head receipt describes the receiver's last known action.
      // An earlier A ACK cannot certify A after B or an unknown later push.
      const validCurrent = existing.sequence === state.highwater && (!state.signout || existing.sequence > state.signout.sequence);
      return {status:validCurrent && existing.status === "confirmed" ? "confirmed" : "held"};
    }
    if (state.highwater >= MAX_RECEIPTS) throw fail();
    const highwater = state.highwater + 1;
    const next: PairingState = {...state,highwater,tokenReceipts:{...state.tokenReceipts,[tokenHash]:{sequence:highwater,status:"started"}}};
    await this.persist(next);
    return {status:"ready",reservation:this.reservation(next)};
  }
  /** Intent and sequence are durable BEFORE any local profile clearing. */
  async reserveSignout(cutoff = Date.now()): Promise<{status:"unpaired"|"held"}|{status:"ready";reservation:Reservation}> {
    if (!validCutoff(cutoff) || cutoff === 0) throw fail();
    const state = await this.load();
    if (!state) return {status:"unpaired"};
    const captureCutoff=Math.max(cutoff,state.captureCutoff);
    if (state.signout && state.signout.status !== "confirmed") {
      if (captureCutoff !== state.captureCutoff) await this.persist({...state,captureCutoff});
      return {status:"held"};
    }
    if (state.highwater >= MAX_RECEIPTS) throw fail();
    const highwater = state.highwater + 1;
    const priorSignouts = state.signout ? [...state.priorSignouts,state.signout] : state.priorSignouts;
    const next: PairingState = {...state,highwater,captureCutoff,priorSignouts,signout:{sequence:highwater,status:"started"}};
    await this.persist(next);
    return {status:"ready",reservation:this.reservation(next)};
  }
  /** Advance after local browser reset, before remote sign-out can be ACKed. */
  async advanceCaptureCutoff(cutoff: number): Promise<void> {
    if (!validCutoff(cutoff) || cutoff===0)throw fail();
    const state=await this.load();
    if (state && cutoff>state.captureCutoff) await this.persist({...state,captureCutoff:cutoff});
  }
  async record(reservation: Reservation, op:"push"|"signout", status:PairDeliveryStatus, tokenHash?:string): Promise<void> {
    const state = await this.load();
    if (!state || state.fingerprint !== reservation.fingerprint || state.highwater !== reservation.sequence ||
        !statuses.has(status) || (status as string) === "started") throw fail();
    const previous = op === "signout" ? state.signout : tokenHash && state.tokenReceipts[tokenHash];
    if (!previous || previous.status !== "started" || previous.sequence !== reservation.sequence) throw fail();
    const receipt = {sequence:reservation.sequence,status};
    const next: PairingState = op === "signout" ? {...state,signout:receipt}
      : {...state,tokenReceipts:{...state.tokenReceipts,[tokenHash!]:receipt}};
    await this.persist(next);
  }
}
export function orderedPayload(reservation: Reservation, payload:string):string {
  if (!validServerPeer(reservation.peer) || !sequence(reservation.sequence) || typeof payload !== "string") throw fail();
  return JSON.stringify({version:2,sequence:reservation.sequence,payload});
}
