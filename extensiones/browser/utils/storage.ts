/**
 * Wrapper tipado sobre chrome.storage.local con defaults y fallback
 * cuando la API no está disponible (p. ej. fuera del contexto de extensión).
 *
 * En MV3 el background es un service worker que Chrome duerme a los pocos
 * segundos: TODO el estado del auto-renovador vive aquí, nunca en variables de
 * módulo, porque esas no sobreviven al siguiente despertar.
 */
import { ext } from "./api";

import { DEFAULT_EXTENSION_SETTINGS, sanitizeExtensionSettings, strictExtensionSettings, type ExtensionSettings } from "./settings";

/** Estado del auto-renovador entre despertares del service worker. */
export interface RefreshState {
  /** Intentos seguidos sin conseguir un token nuevo. */
  attempts: number;
  /** Último intento de renovación (ms epoch). */
  lastAttemptAt: number | null;
  /** Última acción ejecutada y por qué, para el popup y el log. */
  lastAction: string | null;
  lastReason: string | null;
  /** Pestaña que abrimos nosotros y que hay que cerrar al capturar. */
  openedTabId: number | null;
  openedAt: number | null;
}

/** Estado de la sincronización con el servidor local de VS Code. */
export interface SyncState {
  /** `exp` del token que VS Code confirmó haber recibido. */
  syncedTokenExp: number | null;
  lastSyncAttemptAt: number | null;
  lastError: string | null;
  /** Local receipts prevent replay after uncertain raw delivery. */
  uncertainTokenFingerprints?:string[];
}

export const EMPTY_REFRESH_STATE: RefreshState = {
  attempts: 0,
  lastAttemptAt: null,
  lastAction: null,
  lastReason: null,
  openedTabId: null,
  openedAt: null,
};

export const EMPTY_SYNC_STATE: SyncState = {
  syncedTokenExp: null,
  lastSyncAttemptAt: null,
  lastError: null,
  uncertainTokenFingerprints:[],
};

export interface StorageSchema {
  clickCount: number;
  installedAt: string | null;
  currentProfile: any;
  lastSyncedAt: string | null;
  /** Última recarga forzada de la pestaña para renovar el token. */
  lastRefreshedAt: string | null;
  refreshState: RefreshState;
  syncState: SyncState;
  /** Se capturó un token alguna vez: sin eso no abrimos pestañas por nuestra cuenta. */
  hasEverCaptured: boolean;
  /** Permitir abrir una pestaña en segundo plano cuando no hay ninguna. */
  autoOpenTab: boolean;
  /**
   * Id del último cierre de sesión que ya se atendió. VS Code publica su
   * petición en el health-check y la deja ahí hasta que alguien la recoge, así
   * que sin esto el latido volvería a cerrar la sesión cada minuto.
   */
  handledSignOutId: string | null;
  /** Ajustes de la extensión (ver utils/settings.ts); viajan en el POST /token. */
  settings: ExtensionSettings;
  /**
   * Pauses all extension activity: token capture, renewal, sync and
   * sign-out polling. The extension stays installed but does nothing (#54).
   */
  paused: boolean;
}

const DEFAULTS: StorageSchema = {
  clickCount: 0,
  installedAt: null,
  currentProfile: null,
  lastSyncedAt: null,
  lastRefreshedAt: null,
  refreshState: EMPTY_REFRESH_STATE,
  syncState: EMPTY_SYNC_STATE,
  hasEverCaptured: false,
  autoOpenTab: true,
  handledSignOutId: null,
  settings: DEFAULT_EXTENSION_SETTINGS,
  paused: false,
};

const isStorageAvailable = (): boolean => Boolean(ext()?.storage?.local);

// Browser-local capture barrier survives service worker restarts. It does
// not depend on credential pairing or receiver state.
const CAPTURE_CUTOFF_KEY="secureCaptureCutoff";
const CAPTURE_CUTOFF_MARKER="secureCaptureCutoffInitialized";
export async function readCaptureCutoff(): Promise<number> {
  try {
    const stored=await ext().storage.local.get([CAPTURE_CUTOFF_KEY,CAPTURE_CUTOFF_MARKER]);
    if (!Object.hasOwn(stored,CAPTURE_CUTOFF_KEY)&&!Object.hasOwn(stored,CAPTURE_CUTOFF_MARKER)) return 0;
    const value=stored[CAPTURE_CUTOFF_KEY];
    if (stored[CAPTURE_CUTOFF_MARKER]!==true||typeof value!=="number"||!Number.isSafeInteger(value)||value<=0)
      throw new Error("Invalid capture cutoff");
    return value;
  } catch { throw new Error("Capture freshness state unavailable. Credential delivery held."); }
}
/** Capture freshness only; not account or receiver identity proof. */
export async function profileFingerprint(token:string):Promise<string>{
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  return [...new Uint8Array(bytes)].map(v=>v.toString(16).padStart(2,"0")).join("");
}
export function uncertainProfileFingerprints(sync:SyncState):string[]|null {
  const entries=Object.hasOwn(sync,"uncertainTokenFingerprints")?sync.uncertainTokenFingerprints:[];
  return Array.isArray(entries)&&entries.length<=128&&entries.every(v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v))?entries:null;
}
export function isFreshCapture(capturedAt:unknown,cutoff:number,now=Date.now()):boolean {
  if(typeof capturedAt!=="string"||!Number.isSafeInteger(cutoff)||cutoff<0)return false;
  const captured=Date.parse(capturedAt);
  return Number.isSafeInteger(captured)&&captured>cutoff&&captured<=now&&new Date(captured).toISOString()===capturedAt;
}
export async function advanceLocalCaptureCutoff(now=Date.now()): Promise<number> {
  if (!Number.isSafeInteger(now)||now<=0) throw new Error("Invalid capture cutoff");
  const cutoff=Math.max(now,await readCaptureCutoff());
  try {
    await ext().storage.local.set({[CAPTURE_CUTOFF_KEY]:cutoff,[CAPTURE_CUTOFF_MARKER]:true});
    if(await readCaptureCutoff()!==cutoff)throw new Error("Cutoff not verified");
    return cutoff;
  } catch { throw new Error("Could not verify capture freshness barrier. Credential delivery held."); }
}

/** Strict clearing, because a swallowed failure could retain an old profile
 * that would otherwise be eligible for a later push. */
export async function clearCurrentProfileVerified(): Promise<void> {
  try {
    await ext().storage.local.set({currentProfile:null});
    const stored = await ext().storage.local.get("currentProfile");
    if (stored.currentProfile !== null) throw new Error("profile not cleared");
  } catch { throw new Error("Local profile clear could not be verified. Credential delivery held."); }
}

/** Strict storage reads for writes; absent legacy state alone may initialize. */
export async function readCredentialSyncState():Promise<SyncState>{
  const stored=await ext().storage.local.get("syncState");
  if(!Object.hasOwn(stored,"syncState"))return {...EMPTY_SYNC_STATE};
  const raw=stored.syncState;
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||!uncertainProfileFingerprints(raw as SyncState))
    throw new Error("Invalid credential delivery state");
  return {...EMPTY_SYNC_STATE,...raw};
}
export async function readCredentialSettings():Promise<ExtensionSettings>{
  const stored=await ext().storage.local.get("settings");
  return strictExtensionSettings(Object.hasOwn(stored,"settings")?stored.settings:undefined);
}
let syncWriteTail:Promise<unknown>=Promise.resolve();
function strictSyncPatch(patch:Partial<SyncState>):Promise<SyncState>{
  const next=syncWriteTail.then(async()=>{
    const current=await readCredentialSyncState();
    const merged={...current,...patch};
    if(!uncertainProfileFingerprints(merged))throw new Error("Invalid credential delivery state");
    await ext().storage.local.set({syncState:merged});
    const verified=await readCredentialSyncState();
    if(JSON.stringify(verified.uncertainTokenFingerprints)!==JSON.stringify(merged.uncertainTokenFingerprints))
      throw new Error("Credential delivery state not verified");
    return merged;
  });
  syncWriteTail=next.catch(()=>undefined);
  return next;
}

export async function getStorage<K extends keyof StorageSchema>(key: K): Promise<StorageSchema[K]> {
  if (!isStorageAvailable()) return DEFAULTS[key];

  try {
    const result = await ext().storage.local.get({ [key]: DEFAULTS[key] });
    // Old companion inference settings are inert even before the next save.
    return (key==="settings"?sanitizeExtensionSettings(result[key]):result[key]) as StorageSchema[K];
  } catch (error) {
    console.error(`[storage] get("${key}") failed:`, error);
    return DEFAULTS[key];
  }
}

export async function setStorage<K extends keyof StorageSchema>(
  key: K,
  value: StorageSchema[K],
): Promise<void> {
  if (!isStorageAvailable()) return;

  try {
    await ext().storage.local.set({ [key]: value });
  } catch (error) {
    console.error(`[storage] set("${key}") failed:`, error);
  }
}

/** Fusiona campos en un valor de objeto (estado del renovador, de la sync…). */
export async function patchStorage<K extends "refreshState" | "syncState">(
  key: K,
  patch: Partial<StorageSchema[K]>,
): Promise<StorageSchema[K]> {
  if(key==="syncState")return await strictSyncPatch(patch as Partial<SyncState>) as StorageSchema[K];
  const current = await getStorage(key);
  const merged = { ...current, ...patch } as StorageSchema[K];
  await setStorage(key, merged);
  return merged;
}

/** Incrementa un contador numérico de forma atómica dentro del storage. */
export async function incrementStorage(
  key: keyof Pick<StorageSchema, "clickCount">,
): Promise<number> {
  const current = await getStorage(key);
  const next = current + 1;
  await setStorage(key, next);
  return next;
}
