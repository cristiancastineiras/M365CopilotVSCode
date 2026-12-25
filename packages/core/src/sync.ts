import {
  TOKEN_SERVER_PORT,
  TOKEN_SERVER_PORTS,
  isTokenServerHealth,
  tokenServerUrl,
  type TokenServerHealth,
} from "./constants";

/**
 * ¿Hay que (re)enviar el perfil al servidor local de VS Code? Compartido por
 * el background de la extensión de navegador y por el userscript, que deciden
 * igual cuándo sincronizar. Puro: el estado y el reloj llegan como argumentos.
 */
export interface SyncContext {
  /** `capturedAt` del perfil guardado (ISO), o null. */
  readonly capturedAt: string | null;
  /** `exp` del token que VS Code confirmó tener, o null. */
  readonly syncedTokenExp: number | null;
  /** `exp` del token guardado ahora. */
  readonly currentTokenExp: number | null;
  readonly hasToken: boolean;
  readonly lastSyncAttemptAt: number | null;
  readonly now: number;
}

/**
 * Lo que distingue al token guardado para saber si VS Code ya lo tiene: su
 * `exp`, o la hora de captura si está cifrado y no lo dice.
 */
export function tokenStamp(
  profile: { claims?: { exp?: number } | null; capturedAt?: string | null } | null | undefined,
): number | null {
  const exp = profile?.claims?.exp;
  if (typeof exp === "number") return exp;
  const capturedAt = Date.parse(profile?.capturedAt ?? "");
  return Number.isNaN(capturedAt) ? null : Math.floor(capturedAt / 1000);
}

/**
 * VS Code contestó y no aceptó el perfil, según el `lastError` del último envío
 * (`HTTP 400`). No es lo mismo que no contestar: hay conexión, pero el token no
 * llega, y lo típico es una extensión de VS Code que no entiende este token.
 */
export function rejectedByVSCode(lastError: string | null | undefined): boolean {
  return /^HTTP \d/.test(lastError ?? "");
}

/** No martillear al servidor local de VS Code cuando está apagado. */
export const RESYNC_COOLDOWN_MS = 30 * 1000;

/**
 * ¿Hay que (re)enviar el perfil a VS Code? Cubre el caso más molesto: VS Code
 * arranca DESPUÉS de que el navegador capturara el token, y sin esto nadie se lo
 * vuelve a mandar hasta que el token cambia.
 */
export function needsResync(context: SyncContext): boolean {
  if (!context.hasToken) return false;
  if (
    context.lastSyncAttemptAt !== null &&
    context.now - context.lastSyncAttemptAt >= 0 &&
    context.now - context.lastSyncAttemptAt < RESYNC_COOLDOWN_MS
  ) {
    return false;
  }
  // Nunca se sincronizó, o lo que VS Code tiene es otro token.
  if (context.syncedTokenExp === null) return true;
  if (context.currentTokenExp === null) return true;
  return context.currentTokenExp !== context.syncedTokenExp;
}

/**
 * Dónde está escuchando el servidor local de VS Code. Compartido por el
 * background de la extensión de navegador y por el userscript.
 *
 * El servidor usa el primer puerto de `TOKEN_SERVER_PORTS` que consigue abrir,
 * así que el navegador no puede darlo por sabido: empieza por el de siempre y,
 * cuando ahí no contesta nadie, pregunta a `/health` en todos a la vez y se
 * queda con el que responda como uno de los nuestros. El token sólo se envía a
 * un puerto de reserva después de esa comprobación.
 *
 * Sin dependencias del entorno: quien lo usa aporta cómo leer `/health`
 * (`fetch` en la extensión, `GM_xmlhttpRequest` en el userscript).
 */
export class TokenServerLocator {
  private current: number = TOKEN_SERVER_PORT;

  /**
   * @param readHealth lee `/health` en esa URL base y devuelve el JSON, o
   * null (o un rechazo) si ahí no contesta nadie.
   */
  private readonly readHealth: (baseUrl: string) => Promise<unknown>;
  private readonly ports: readonly number[];
  constructor(
    readHealth: (baseUrl: string) => Promise<unknown>,
    ports: readonly number[] = TOKEN_SERVER_PORTS,
  ) {
    this.readHealth = readHealth;
    this.ports = ports;
  }

  /** Puerto donde contestó por última vez (el de siempre hasta entonces). */
  get port(): number {
    return this.current;
  }

  /** URL base a la que enviar ahora. */
  get url(): string {
    return tokenServerUrl(this.current);
  }

  /**
   * Busca el servidor en todos los puertos a la vez y recuerda dónde está.
   * Devuelve su `/health`, o null si no escucha en ninguno (y entonces no
   * cambia de puerto: lo normal es que VS Code esté cerrado).
   */
  async locate(): Promise<TokenServerHealth | null> {
    const found = await firstFound(
      this.ports.map(async (port) => {
        const health = await this.readHealth(tokenServerUrl(port));
        return isTokenServerHealth(health) ? { port, health } : null;
      }),
    );
    if (!found) return null;
    this.current = found.port;
    return found.health;
  }
}

/** La primera promesa que da un valor; null si ninguna lo da. */
function firstFound<T>(attempts: readonly Promise<T | null>[]): Promise<T | null> {
  return new Promise((resolve) => {
    let pending = attempts.length;
    if (pending === 0) resolve(null);
    const settle = (value: T | null): void => {
      pending -= 1;
      if (value !== null) resolve(value);
      else if (pending === 0) resolve(null);
    };
    for (const attempt of attempts) attempt.then(settle, () => settle(null));
  });
}
