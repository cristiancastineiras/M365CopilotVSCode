/**
 * Contrato de red entre la extensión de navegador, los userscripts de
 * Tampermonkey y el servidor local de la extensión de VS Code.
 *
 * Es la ÚNICA fuente de verdad: si el puerto o la ruta se desincronizan, el
 * token deja de sincronizarse silenciosamente (exactamente el bug que había
 * cuando el navegador apuntaba a 39283/profile y el servidor escuchaba en
 * 51827/token). Manténlo aquí y consúmelo desde ambos lados.
 *
 * `TOKEN_SERVER_PORT` es el puerto de siempre y el primero que se prueba; no
 * es el único (ver `TOKEN_SERVER_PORTS`).
 */
export const TOKEN_SERVER_HOST = "localhost";
export const TOKEN_SERVER_PORT = 51827;
export const TOKEN_SERVER_URL = `http://${TOKEN_SERVER_HOST}:${TOKEN_SERVER_PORT}`;

/**
 * Puertos por defecto del servidor local (el de la extensión de VS Code).
 * El servidor puede escuchar en varios a la vez (ver
 * `m365copilot.tokenServer.ports`); el primero es el contrato histórico.
 */
export const DEFAULT_TOKEN_SERVER_PORTS: readonly number[] = [TOKEN_SERVER_PORT];

/** Rango válido para un puerto local configurable y tope de la lista. */
export const TOKEN_SERVER_PORT_MIN = 1024;
export const TOKEN_SERVER_PORT_MAX = 65535;
export const MAX_TOKEN_SERVER_PORTS = 8;

/**
 * Normaliza una lista de puertos leída de cualquier sitio (settings de VS
 * Code, ajustes de la extensión de navegador…): sólo enteros en rango, sin
 * duplicados, con tope; si no queda ninguno válido cae en el contrato por
 * defecto. Pura, para compartirla entre ambos lados.
 */
export function sanitizeTokenServerPorts(value: unknown): number[] {
  if (!Array.isArray(value)) return [...DEFAULT_TOKEN_SERVER_PORTS];
  const out: number[] = [];
  for (const entry of value) {
    const n = typeof entry === "string" ? Number(entry) : entry;
    if (
      typeof n === "number" &&
      Number.isInteger(n) &&
      n >= TOKEN_SERVER_PORT_MIN &&
      n <= TOKEN_SERVER_PORT_MAX &&
      !out.includes(n)
    ) {
      out.push(n);
      if (out.length >= MAX_TOKEN_SERVER_PORTS) break;
    }
  }
  return out.length > 0 ? out : [...DEFAULT_TOKEN_SERVER_PORTS];
}

/**
 * Puertos en los que puede escuchar el servidor local, por orden de
 * preferencia: el de siempre y dos de reserva.
 *
 * El de siempre cae dentro del rango dinámico de Windows (49152-65535), del
 * que Hyper-V, WSL2 y Docker reservan bloques al azar en cada arranque
 * (`netsh interface ipv4 show excludedportrange protocol=tcp`). Si le toca,
 * `listen` falla con `EACCES` y no hay nada que el usuario pueda configurar.
 * Los de reserva quedan por debajo de ese rango. El servidor usa el primero
 * que consigue abrir y el navegador lo encuentra preguntando a `/health` en
 * todos (ver `TokenServerLocator` en sync.ts).
 */
export const TOKEN_SERVER_PORTS: readonly number[] = [TOKEN_SERVER_PORT, 41827, 31827];

/** URL base del servidor local en uno de sus puertos. */
export function tokenServerUrl(port: number = TOKEN_SERVER_PORT): string {
  return `http://${TOKEN_SERVER_HOST}:${port}`;
}

/**
 * Prefijo del campo `service` con el que contesta `/health` cualquier cliente
 * de este proyecto (`m365-copilot-vscode`, `m365-copilot-tui`).
 */
export const TOKEN_SERVER_SERVICE_PREFIX = "m365-copilot";

/** Lo que contesta `/health`. */
export interface TokenServerHealth {
  readonly status?: string;
  readonly service: string;
  /** Cierre de sesión pedido desde VS Code y todavía sin atender. */
  readonly pendingSignOut?: { readonly id?: string } | null;
}

/**
 * ¿Es la respuesta de `/health` de uno de los nuestros? Con varios puertos
 * candidatos, que algo conteste en uno de ellos ya no basta: otro programa
 * puede estar usándolo, y a ése no hay que mandarle el token.
 */
export function isTokenServerHealth(payload: unknown): payload is TokenServerHealth {
  if (!payload || typeof payload !== "object") return false;
  const service = (payload as { service?: unknown }).service;
  return typeof service === "string" && service.startsWith(TOKEN_SERVER_SERVICE_PREFIX);
}

/** Ruta donde el servidor de VS Code recibe el perfil/token (POST). */
export const TOKEN_ENDPOINT_PATH = "/token";
/** Ruta de health-check para saber si VS Code está escuchando (GET). */
export const HEALTH_ENDPOINT_PATH = "/health";
/**
 * Ruta por la que la extensión de navegador avisa de que ya ha cerrado la
 * sesión de Microsoft (POST). El health-check es además el canal de ida: ahí
 * VS Code publica la petición pendiente, y el navegador la recoge en su
 * siguiente latido (ver signOut.ts).
 */
export const SIGNOUT_ENDPOINT_PATH = "/signout";

/**
 * Web de M365 Copilot: donde se captura el token. La extensión de navegador
 * abre aquí una pestaña en segundo plano para renovarlo, y la de VS Code la
 * ofrece cuando el token falta o caduca.
 */
export const M365_CHAT_URL = "https://m365.cloud.microsoft/chat/";

/**
 * Dominios donde los content scripts (interceptor + puente) tienen que
 * inyectarse para capturar el token. Es la ÚNICA fuente de verdad: los dos
 * content scripts la consumen, así que no se pueden desincronizar.
 *
 * Tiene que cubrir TODA superficie donde la web abre el WebSocket del chat o
 * guarda el token de MSAL, no sólo `m365.cloud.microsoft`:
 * - `*.cloud.microsoft`     el chat actual (m365, copilot…).
 * - `*.microsoft365.com`    el portal nuevo (antes office.com); es por donde
 *                            entra mucha gente, sobre todo desde Edge.
 * - `*.office.com`          Outlook/Office en la web embeben BizChat.
 * - `teams.microsoft.com`   Copilot dentro de Teams.
 * - `*.copilot.com`         el chat de las cuentas personales (incluye `copilot.com`).
 *
 * Antes la lista era más estrecha que los `host_permissions` del manifest, así
 * que en esas otras superficies el interceptor ni siquiera arrancaba: ni log ni
 * captura. Debe ir acompañada de `all_frames` — el chat suele vivir en un
 * iframe, y sin eso el interceptor sólo corre en el documento de arriba.
 */
export const COPILOT_CONTENT_MATCHES = [
  "https://*.cloud.microsoft/*",
  "https://*.microsoft365.com/*",
  "https://*.office.com/*",
  "https://teams.microsoft.com/*",
  "https://*.copilot.com/*",
] as const;

/** Clave de localStorage donde el interceptor del navegador acumula la captura. */
export const CAPTURE_STORE_KEY = "m365copilot.capture.v1";

/**
 * Marcador de los mensajes `window.postMessage` entre el interceptor (mundo
 * MAIN) y el puente (mundo ISOLATED) de la extensión de navegador.
 */
export const BRIDGE_MESSAGE_MARKER = "__m365copilot";
