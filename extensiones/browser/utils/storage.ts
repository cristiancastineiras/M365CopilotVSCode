/**
 * Wrapper tipado sobre chrome.storage.local con defaults y fallback
 * cuando la API no está disponible (p. ej. fuera del contexto de extensión).
 *
 * En MV3 el background es un service worker que Chrome duerme a los pocos
 * segundos: TODO el estado del auto-renovador vive aquí, nunca en variables de
 * módulo, porque esas no sobreviven al siguiente despertar.
 */
import { ext } from "./api";
import type { PairedReceiverEndpoint, PairDeliveryStatus } from "./receiver";
import type { PairingStorage, PairingState } from "./pairingJournal";

import { DEFAULT_EXTENSION_SETTINGS, type ExtensionSettings } from "./settings";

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
  /** Explicit out-of-band pairing; not part of transmitted settings. */
  pairedReceivers: PairedReceiverEndpoint[];
  pairedDelivery: {tokenHash:string; receipts:Record<string,PairDeliveryStatus|"started">} | null;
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
  pairedReceivers: [],
  pairedDelivery: null,
};

const isStorageAvailable = (): boolean => Boolean(ext()?.storage?.local);

// Pairing is not ordinary settings. Do not silently fall back to defaults on
// read/write failure; keys must be invisible to content scripts.
const PAIRING_KEY = "explicitServerPairingV2";
const PROVISIONED_KEY = "explicitServerPairingV2Provisioned";
let trustedStorage: Promise<void> | undefined;
async function requireTrustedStorage(): Promise<void> {
  if (!trustedStorage) trustedStorage = (async () => {
    const storage = ext()?.storage?.local;
    if (!storage || typeof storage.setAccessLevel !== "function")
      throw new Error("Trusted extension storage unavailable. Secure server pairing held.");
    try { await storage.setAccessLevel({accessLevel:"TRUSTED_CONTEXTS"}); }
    catch { throw new Error("Trusted extension storage unavailable. Secure server pairing held."); }
  })();
  return trustedStorage;
}

// The browser-local capture barrier also protects resets made before a
// server pair exists. Paired state independently retains its own cutoff.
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
 * that would otherwise be eligible for a later fresh-sequence push. */
export async function clearCurrentProfileVerified(): Promise<void> {
  try {
    await ext().storage.local.set({currentProfile:null});
    const stored = await ext().storage.local.get("currentProfile");
    if (stored.currentProfile !== null) throw new Error("profile not cleared");
  } catch { throw new Error("Local profile clear could not be verified. Credential delivery held."); }
}

export const securePairingStorage: PairingStorage = {
  async read(): Promise<unknown> {
    try {
      const result = await ext().storage.local.get([PAIRING_KEY,PROVISIONED_KEY]);
      if (!Object.hasOwn(result,PAIRING_KEY) && !Object.hasOwn(result,PROVISIONED_KEY)) return null;
      await requireTrustedStorage();
      const trusted = await ext().storage.local.get([PAIRING_KEY,PROVISIONED_KEY]);
      if (trusted[PROVISIONED_KEY] !== true || !Object.hasOwn(trusted,PAIRING_KEY)) throw new Error("Pairing removed");
      return trusted[PAIRING_KEY];
    } catch { throw new Error("Secure pairing read failed. No credential delivery."); }
  },
  async write(state: PairingState): Promise<void> {
    await requireTrustedStorage();
    try { await ext().storage.local.set({[PAIRING_KEY]:state,[PROVISIONED_KEY]:true}); }
    catch { throw new Error("Secure pairing write failed. No credential delivery."); }
  },
};

export async function getStorage<K extends keyof StorageSchema>(key: K): Promise<StorageSchema[K]> {
  if (!isStorageAvailable()) return DEFAULTS[key];

  try {
    const result = await ext().storage.local.get({ [key]: DEFAULTS[key] });
    return result[key] as StorageSchema[K];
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
