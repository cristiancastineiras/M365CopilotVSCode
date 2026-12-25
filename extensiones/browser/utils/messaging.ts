/**
 * Protocolo de mensajería tipado entre popup, background y content scripts.
 * Evita strings mágicos y respuestas sin validar.
 */

import type { AccountKind } from "@m365copilot/core";
import { ext } from "./api";
import type { HardResetReport } from "./hardReset";
import type { RefreshState, SyncState } from "./storage";
import type { PairedReceiverEndpoint } from "./receiver";

/** Lo que el popup necesita para explicar en una pantalla qué está pasando. */
export interface RefreshStatus {
  profile: any;
  lastSyncedAt: string | null;
  /** Minutos hasta la caducidad del token guardado, o null si no se sabe. */
  minutesLeft: number | null;
  /** Personal o de empresa, según el token guardado; null sin token. */
  accountKind: AccountKind | null;
  refreshState: RefreshState;
  syncState: SyncState;
  autoOpenTab: boolean;
  paused: boolean;
}

export interface MessageMap {
  PING: { request: void; response: { status: "pong"; url?: string } };
  GET_PROFILE: { request: void; response: { profile: any; lastSyncedAt: string | null } };
  GET_SERVER_PAIR_STATUS: {request:void; response:{configured:boolean;held:boolean;port?:number}};
  PROVISION_SERVER_PAIR: {request:{peer:PairedReceiverEndpoint;freshConfirmed:true};response:{status:"ok"}};
  CHECK_VSCODE: { request: void; response: { connected: boolean } };
  /**
   * Estado del perfil que tiene el backend local (m365-copilot-server) en su
   * receptor: permite distinguir "el receptor responde" de "el servidor acepta
   * el token ahora mismo". `null` si ningún puerto respondió.
   */
  GET_SERVER_STATUS: {
    request: void;
    response: {
      port: number;
      configured: boolean;
      usable: boolean;
      rejected: boolean;
      expiresInMinutes: number | null;
      capturedAt: string | null;
    } | null;
  };
  PROFILE_UPDATED: { request: any; response: { status: "ok" } };
  COPY_PROFILE: { request: void; response: { profile: any; text: string } };
  COPY_TOKEN: { request: void; response: { token: string } };
  SEND_TO_VSCODE: { request: void; response: { status: "ok" } };
  /** Estado completo del auto-renovador, para el popup. */
  GET_STATUS: { request: void; response: RefreshStatus };
  /** Renovar ya, saltándose el backoff (botón del popup). */
  FORCE_REFRESH: { request: void; response: { action: string; reason: string } };
  /** Permitir o no que la extensión abra una pestaña de M365 por su cuenta. */
  SET_AUTO_OPEN: { request: boolean; response: { autoOpenTab: boolean } };
  /** Pause or resume all extension activity (capture, renewal, sync). */
  SET_PAUSED: { request: boolean; response: { paused: boolean } };
  /**
   * Cerrar la sesión de Microsoft entera (cookies, MSAL, almacenamiento) y
   * dejar al usuario en el login. Lo piden tres sitios: el botón del popup
   * (sin `requestId`), el content script cuando VS Code abre la web con el
   * marcador de cierre de sesión, y el propio latido cuando VS Code deja una
   * petición pendiente en su servidor local.
   *
   * Con `requestId`, el background sólo obedece si ese id es el que VS Code
   * tiene pendiente: el marcador viaja en una URL, y cualquier web podría
   * enlazarla.
   */
  HARD_RESET: {
    request: { requestId?: string | null; driveTabId?: number | null } | void;
    response: HardResetReport;
  };
  /**
   * background → content script: vuelve a mirar la caché de MSAL. La web renueva
   * su propio token sola; muchas veces basta con recogerlo, sin recargar nada.
   */
  RESCAN_TOKEN: { request: void; response: { status: "ok" } };
  /**
   * El popup guardó ajustes nuevos en storage: si hay perfil, el background
   * reenvía el POST /token para que el backend los aplique ya.
   */
  SETTINGS_CHANGED: { request: void; response: { status: "ok" } };
}

export type MessageType = keyof MessageMap;

type RequestOf<T extends MessageType> = MessageMap[T]["request"];
type ResponseOf<T extends MessageType> = MessageMap[T]["response"];

export interface Envelope<T extends MessageType = MessageType> {
  type: T;
  payload: RequestOf<T>;
}

function isEnvelope(value: unknown): value is Envelope {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof (value as { type: unknown }).type === "string"
  );
}

/** Envía un mensaje tipado al background o al content script. */
export async function sendMessage<T extends MessageType>(
  type: T,
  payload: RequestOf<T>,
  tabId?: number,
): Promise<ResponseOf<T>> {
  const envelope: Envelope<T> = { type, payload };
  let response: unknown;
  try {
    response =
      tabId !== undefined
        ? await ext().tabs.sendMessage(tabId, envelope)
        : await ext().runtime.sendMessage(envelope);
  } catch (error) {
    throw new Error(
      `[messaging] Failed to send "${type}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  // A handler that threw answers `{ error }` (see registerHandlers). Before,
  // that object was returned as if it were the real response — a failed
  // "Send to VS Code" showed "✓ Sent" and its error message never appeared.
  if (isErrorResponse(response)) throw new Error(response.error);
  return response as ResponseOf<T>;
}

function isErrorResponse(value: unknown): value is { error: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 1 &&
    typeof (value as { error?: unknown }).error === "string"
  );
}

type Handler<T extends MessageType> = (
  payload: RequestOf<T>,
  sender: chrome.runtime.MessageSender,
) => ResponseOf<T> | Promise<ResponseOf<T>>;

/**
 * Registra handlers tipados. Devuelve true para respuestas async.
 * Lanza con contexto si el handler falla, en vez de colgar el puerto.
 */
export function registerHandlers(handlers: {
  [K in MessageType]?: Handler<K>;
}): void {
  ext().runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
    if (!isEnvelope(rawMessage)) return false;

    const handler = handlers[rawMessage.type];
    if (!handler) return false;

    Promise.resolve()
      .then(() => (handler as Handler<MessageType>)(rawMessage.payload, sender))
      .then(sendResponse)
      .catch((error: unknown) => {
        console.error(`[messaging] Handler for "${rawMessage.type}" failed:`, error);
        sendResponse({
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return true; // respuesta asíncrona
  });
}
