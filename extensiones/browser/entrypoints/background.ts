import {
  HEALTH_ENDPOINT_PATH,
  TokenServerLocator,
  accountKind,
  isTokenUsable,
  profileFromCapture,
  rejectedByVSCode,
  supersedesCapture,
  tokenStamp,
  type CopilotProfile,
  TOKEN_SERVER_PORT,
  isTokenServerHealth,
} from "@m365copilot/core";
import { CredentialDeliveryFence, fetchReceiver, postPairedReceivers } from "@/utils/receiver";
import { ext } from "@/utils/api";
import { registerHandlers } from "@/utils/messaging";
import {
  EMPTY_REFRESH_STATE,
  EMPTY_SYNC_STATE,
  getStorage,
  patchStorage,
  setStorage,
  securePairingStorage,
  clearCurrentProfileVerified,
  readCaptureCutoff,
  advanceLocalCaptureCutoff,
} from "@/utils/storage";
import { PairingJournal, hash, orderedPayload, validServerPeer, type Reservation } from "@/utils/pairingJournal";
import { hardResetMicrosoftSession, type HardResetReport } from "@/utils/hardReset";

import { buildTokenPayload } from "@/utils/syncPayload";
import { logger } from "@/utils/logger";
import { t } from "@/utils/i18n";
import {
  describeMinutesLeft,
  forceRefreshNow,
  onTokenCaptured,
  runRefreshCycle,
  setupTokenRefresher,
} from "@/utils/tokenRefresher";

/** How long a candidate port gets to answer `/health`. */
const HEALTH_TIMEOUT_MS = 3000;

/** `syncState.lastError` when the stored token had already expired (not sent). */
const TOKEN_EXPIRED_SYNC_ERROR = "token-expired";

export default defineBackground(() => {
  logger.info("M365 Copilot Background Script loaded", { id: ext().runtime.id });

  /**
   * Dónde escucha VS Code. No siempre es el puerto de siempre: si en ese
   * equipo está reservado (Hyper-V, WSL2 o Docker en Windows), el servidor
   * abre uno de reserva y aquí se le encuentra preguntando a `/health`.
   */
  const vscode = new TokenServerLocator(async (baseUrl) => {
    // Con límite: en un puerto de reserva puede haber otro programa que acepte
    // la conexión y no conteste nunca, y la búsqueda se quedaría esperándole.
    const res = await fetch(`${baseUrl}${HEALTH_ENDPOINT_PATH}`, {
      method: "GET",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return res.ok ? await res.json() : null;
  });

  async function effectivePorts(ports: readonly number[]): Promise<number[]> {
    if (!ports.includes(TOKEN_SERVER_PORT)) return [...ports];
    // Prefer the configured historical port when it still belongs to M365.
    try {
      const res = await fetch("http://localhost:" + TOKEN_SERVER_PORT + HEALTH_ENDPOINT_PATH, {
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      });
      if (res.ok && isTokenServerHealth(await res.json())) return [...ports];
    } catch { /* default port unavailable */ }
    const health = await vscode.locate();
    if (!health) return ports.filter(port => port !== TOKEN_SERVER_PORT);
    return [...new Set(ports.map(port => port === TOKEN_SERVER_PORT ? vscode.port : port))];
  }

  // Construye un perfil completo a partir del store crudo (misma forma que el userscript).
  function buildProfile(store: any): CopilotProfile | null {
    return store ? profileFromCapture(store, navigator.userAgent) : null;
  }

  /**
   * Envía el perfil al servidor local de la extensión de VS Code y deja
   * constancia de qué token quedó sincronizado: es lo que permite al
   * auto-renovador saber si hace falta reenviar (p. ej. porque VS Code arrancó
   * después de la captura) sin repetir POSTs a ciegas.
   */
  const credentialFence = new CredentialDeliveryFence();
  const journal = new PairingJournal(securePairingStorage);
  function sendProfileToVSCode(store: unknown): Promise<boolean> {
    return credentialFence.send(() => deliverProfile(store));
  }

  async function deliverProfile(store: unknown): Promise<boolean> {
    if (await getStorage("paused")) return false;
    const profile = buildProfile(store);
    if (!profile) return false;
    // A captured object may have survived a reset or a newer account switch.
    const currentStore=await getStorage("currentProfile");
    const current=buildProfile(currentStore);
    const capturedAt=(store as {capturedAt?:unknown} | null)?.capturedAt;
    if (!current || current.accessToken !== profile.accessToken || capturedAt !== currentStore?.capturedAt) return false;

    await patchStorage("syncState", { lastSyncAttemptAt: Date.now() });

    if (!isTokenUsable(profile)) {
      logger.warn("El token guardado ya caducó: no se envía a VS Code");
      await patchStorage("syncState", { lastError: TOKEN_EXPIRED_SYNC_ERROR });
      return false;
    }

    try {
      const settings = await getStorage("settings");
      const tokenHash = await hash(profile.accessToken);
      const admission = await journal.reservePush(tokenHash,capturedAt,await readCaptureCutoff());
      if (admission.status === "held")
        throw new Error("Previous delivery or sign-out unresolved, or token retired. Do not replay.");
      if (admission.status === "ready") {
        const reservation = admission.reservation;
        const [receipt] = await postPairedReceivers([reservation.peer],"push",
          orderedPayload(reservation,JSON.stringify(buildTokenPayload(profile,settings))));
        const status = receipt?.status ?? "unknown";
        await journal.record(reservation,"push",status,tokenHash);
        if (status !== "confirmed") throw new Error("Secure server delivery not confirmed. Do not replay.");
      }

      logger.info("Profile securely delivered to paired M365 server");
      await setStorage("lastSyncedAt", new Date().toISOString());
      await patchStorage("syncState", {
        syncedTokenExp: tokenStamp(profile),
        lastError: null,
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn("Failed to send profile to VS Code (VS Code may not be running):", message);
      // No es un error crítico; VS Code puede no estar ejecutándose. El
      // auto-renovador reintentará en el siguiente latido.
      await patchStorage("syncState", { lastError: message });
      return false;
    }
  }

  // ¿Está el servidor local de VS Code escuchando?
  async function isVSCodeReachable(): Promise<boolean> {
    return (await readHealth()) !== null;
  }

  /** El health-check es además por donde VS Code pide cerrar la sesión. */
  interface Health {
    status?: string;
    /** Cierre de sesión pedido desde VS Code y todavía sin atender. */
    pendingSignOut?: { id?: string } | null;
  }

  /** GET /status del receptor: metadatos del perfil sin secretos. */
  interface ServerStatus {
    ok?: boolean;
    profile?: {
      configured?: boolean;
      usable?: boolean;
      rejected?: boolean;
      expiresInMinutes?: number | null;
      capturedAt?: string | null;
    } | null;
  }

  async function readServerStatus(): Promise<{
    port: number;
    configured: boolean;
    usable: boolean;
    rejected: boolean;
    expiresInMinutes: number | null;
    capturedAt: string | null;
  } | null> {
    try {
      const settings = await getStorage("settings");
      for (const port of await effectivePorts(settings.receiver.ports)) {
        try {
          const res = await fetchReceiver([port], "/status", { method: "GET" });
          if (res === null || !res.ok) continue;
          const body = (await res.json()) as ServerStatus;
          const p = body.profile ?? null;
          return {
            port,
            configured: p?.configured ?? false,
            usable: p?.usable ?? false,
            rejected: p?.rejected ?? false,
            expiresInMinutes: p?.expiresInMinutes ?? null,
            capturedAt: p?.capturedAt ?? null,
          };
        } catch {
          // Puerto caído: se prueba el siguiente.
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async function readHealth(): Promise<Health | null> {
    try {
      const settings = await getStorage("settings");
      const res = await fetchReceiver(await effectivePorts(settings.receiver.ports), HEALTH_ENDPOINT_PATH, { method: "GET" });
      if (res === null || !res.ok) return null;
      return (await res.json()) as Health;
    } catch {
      return null;
    }
  }

  /** Id del cierre de sesión que VS Code tiene pendiente, si hay alguno. */
  async function pendingSignOutId(): Promise<string | null> {
    // Public health cannot cause a sign-out. Reverse authenticated control
    // remains deliberately held.
    return null;
  }

  /**
   * Avisa a VS Code de que la sesión ya está cerrada, con el informe de lo que
   * se borró: es lo que cierra el aviso de progreso del editor y lo que hace
   * que borre también el token que tenía guardado. Si no está escuchando no
   * pasa nada — su token lo borró antes de pedirlo.
   */
  async function reportSignOutToServer(reservation: Reservation, id: string, report: HardResetReport): Promise<void> {
    try {
      const [receipt] = await postPairedReceivers([reservation.peer],"signout",
        orderedPayload(reservation,JSON.stringify({id,report})));
      const status = receipt?.status ?? "unknown";
      await journal.record(reservation,"signout",status);
      if (status !== "confirmed") throw new Error("Sign-out not confirmed");
    } catch {
      const message = "Paired server sign-out unconfirmed. Further credential delivery held until explicit repair/re-pair; no replay.";
      report.errors.push(message);
      logger.warn(message);
    }
  }

  /**
   * Cierra la sesión de Microsoft y deja la extensión como recién instalada.
   *
   * El estado guardado se limpia ANTES de borrar el navegador: así, si algo
   * del borrado falla a medias, lo que queda es «no hay token» (que el
   * renovador sabe manejar) y no un token válido con la sesión ya cerrada.
   * `hasEverCaptured` vuelve a false a propósito — es lo que impide que el
   * siguiente latido se ponga a abrir pestañas mientras el usuario está
   * escribiendo su contraseña.
   */
  function hardReset(
    options: { requestId?: string | null; driveTabId?: number | null } = {},
  ) {
    return credentialFence.reset(() => resetMicrosoftSession(options));
  }

  async function resetMicrosoftSession(
    options: { requestId?: string | null; driveTabId?: number | null },
  ) {
    const requestId = options.requestId ?? null;
    // Reserve a durable revocation intent before any browser-local clearing.
    // A crash or lost ACK leaves the pair held across service worker restarts.
    const signout = await journal.reserveSignout(await advanceLocalCaptureCutoff());
    if (signout.status === "unpaired") {
      const legacy = await getStorage("pairedReceivers");
      if (legacy.some(peer=>peer?.pair?.remoteRole === "server"))
        throw new Error("Legacy server pairing cannot establish ordered sign-out. Explicit repair required.");
    }
    await clearCurrentProfileVerified();
    await setStorage("lastSyncedAt", null);
    await setStorage("hasEverCaptured", false);
    await setStorage("refreshState", {
      ...EMPTY_REFRESH_STATE,
      lastAction: "needsUser",
      lastReason: "sesión cerrada a petición",
    });
    await setStorage("syncState", { ...EMPTY_SYNC_STATE });
    if (requestId) await setStorage("handledSignOutId", requestId);

    const report = await hardResetMicrosoftSession({ driveTabId: options.driveTabId ?? null });
    // Captures generated during logout are also stale. Persist this second
    // fence before the paired server can acknowledge sign-out.
    await journal.advanceCaptureCutoff(await advanceLocalCaptureCutoff());
    if (signout.status === "ready") await reportSignOutToServer(signout.reservation,requestId ?? crypto.randomUUID(),report);
    if (signout.status === "held") report.errors.push("Prior server sign-out unresolved. No replay; repair/re-pair required.");
    return report;
  }

  /**
   * Recoge la petición que VS Code haya dejado en su servidor local. Es el
   * camino de respaldo del marcador en la URL (ver content.ts): si esa pestaña
   * no llega a cargar — el navegador estaba cerrado, la web no responde —, el
   * cierre de sesión llega igual en el siguiente latido.
   */
  async function pollSignOutRequest(): Promise<void> {
    const id = await pendingSignOutId();
    if (!id) return;
    if ((await getStorage("handledSignOutId")) === id) return;
    logger.info(`VS Code pide cerrar la sesión (${id}); atendiéndolo`);
    await hardReset({ requestId: id });
  }

  // Los handlers se registran ANTES de arrancar nada más: si el arranque del
  // auto-renovador falla (una API que falta, un permiso ausente…), el popup y la
  // sincronización tienen que seguir funcionando. Justamente eso es lo que
  // rompía la extensión entera cuando `chrome.alarms` no existía.
  // Only the extension's own popup, never a content script or arbitrary web
  // origin, may configure a pairing. Do not echo the secret back to the UI.
  function requirePairingPopup(sender: chrome.runtime.MessageSender): void {
    if (sender.id !== ext().runtime.id || sender.url !== ext().runtime.getURL("popup.html"))
      throw new Error("Explicit server pairing must be configured in the extension popup.");
  }

  registerHandlers({
    PING: () => ({ status: "pong" as const }),

    GET_SERVER_PAIR_STATUS: async (_payload,sender) => {
      requirePairingPopup(sender);
      try {
        const state = await journal.load();
        if (!state) return {configured:false,held:false};
        return {configured:true,held:!!state.signout && state.signout.status !== "confirmed",port:state.peer.port};
      } catch { return {configured:false,held:true}; }
    },

    PROVISION_SERVER_PAIR: async (payload,sender) => {
      requirePairingPopup(sender);
      if (payload?.freshConfirmed !== true || !validServerPeer(payload.peer))
        throw new Error("Fresh server pairing authorization and valid identity/key required.");
      return credentialFence.reset(async () => {
        // Previously provisioned legacy peers cannot be silently reset to v2
        // counter zero with their existing key.
        let legacy: unknown;
        try { legacy = (await ext().storage.local.get("pairedReceivers")).pairedReceivers; }
        catch { throw new Error("Could not verify prior pairing configuration; no provisioning."); }
        if (legacy !== undefined && !Array.isArray(legacy))
          throw new Error("Prior pairing configuration invalid; explicit fresh repair required.");
        if (Array.isArray(legacy) && legacy.some(peer=>peer?.pair?.keyHex === payload.peer.pair.keyHex))
          throw new Error("Legacy pairing key cannot be reused. Provision a new server pair.");
        await journal.provision(payload.peer);
        // The old peer's sync receipt cannot suppress a normal refresh to
        // the fresh pair; provisioning itself never transfers credentials.
        await setStorage("lastSyncedAt",null);
        await setStorage("syncState",{...EMPTY_SYNC_STATE});
        return {status:"ok" as const};
      });
    },

    GET_PROFILE: async () => {
      const profile = await getStorage("currentProfile");
      const lastSyncedAt = await getStorage("lastSyncedAt");
      return { profile, lastSyncedAt };
    },

    GET_STATUS: async () => {
      const profile = await getStorage("currentProfile");
      return {
        profile,
        lastSyncedAt: await getStorage("lastSyncedAt"),
        minutesLeft: describeMinutesLeft(profile),
        accountKind: accountKind(profile),
        refreshState: await getStorage("refreshState"),
        syncState: await getStorage("syncState"),
        autoOpenTab: await getStorage("autoOpenTab"),
        paused: await getStorage("paused"),
      };
    },

    FORCE_REFRESH: async () => {
      const decision = await forceRefreshNow();
      return { action: decision.action, reason: decision.reason };
    },

    SET_AUTO_OPEN: async (enabled: boolean) => {
      await setStorage("autoOpenTab", Boolean(enabled));
      return { autoOpenTab: Boolean(enabled) };
    },

    SET_PAUSED: async (paused: boolean) => {
      await setStorage("paused", Boolean(paused));
      logger.info(paused ? "Extension paused by user" : "Extension resumed by user");
      return { paused: Boolean(paused) };
    },

    CHECK_VSCODE: async () => {
      const connected = await isVSCodeReachable();
      return { connected };
    },

    GET_SERVER_STATUS: async () => {
      return await readServerStatus();
    },

    PROFILE_UPDATED: async (data: any) => {
      await credentialFence.capture(async () => {
        if (await getStorage("paused")) return;
        if (!await journal.acceptsCapture(data?.capturedAt,await readCaptureCutoff())) {
          logger.warn("Stale or unverified capture timestamp ignored after session reset.");
          return;
        }
        const previous = await getStorage("currentProfile");
        if (!supersedesCapture(previous, data)) {
          logger.debug("Un frame publicó una captura que no mejora la guardada; se ignora");
          return;
        }
        await setStorage("currentProfile", data);

        const isNewToken = Boolean(data?.accessToken) && data.accessToken !== previous?.accessToken;
        if (isNewToken) {
          // Reinicia el backoff y recoge la pestaña que hubiéramos abierto.
          await onTokenCaptured(data);
        }

        // Un único envío por actualización: antes esto lo hacía además un listener
        // de `chrome.storage.onChanged`, así que cada captura mandaba dos POST.
        await sendProfileToVSCode(data);
      });
      return { status: "ok" as const };
    },

    COPY_PROFILE: async () => {
      const data = await getStorage("currentProfile");
      const profile = buildProfile(data);
      if (!profile) {
        throw new Error(t("error.noProfile"));
      }
      return { profile, text: JSON.stringify(profile, null, 2) };
    },

    COPY_TOKEN: async () => {
      const data = await getStorage("currentProfile");
      if (!data || !data.accessToken) {
        throw new Error(t("error.noToken"));
      }
      return { token: data.accessToken };
    },

    HARD_RESET: async (payload, sender) => {
      const requestId = payload?.requestId ?? null;
      // El marcador viaja en una URL, así que el content script que lo ve no
      // prueba nada por sí mismo: cualquier web podría enlazarla. Sólo se
      // obedece si ese id es el que VS Code tiene pendiente de verdad.
      if (requestId && (await pendingSignOutId()) !== requestId) {
        throw new Error(t("error.signOutNotRequested"));
      }
      return hardReset({
        requestId,
        driveTabId: payload?.driveTabId ?? sender.tab?.id ?? null,
      });
    },

    SETTINGS_CHANGED: async () => {
      // Ajustes nuevos: si hay perfil guardado se reenvía el POST para que el
      // backend aplique los settings sin esperar a la siguiente captura.
      const data = await getStorage("currentProfile");
      if (buildProfile(data)) {
        await sendProfileToVSCode(data);
      }
      return { status: "ok" as const };
    },

    SEND_TO_VSCODE: async () => {
      const data = await getStorage("currentProfile");
      if (!buildProfile(data)) {
        throw new Error(t("error.noProfile"));
      }
      const ok = await sendProfileToVSCode(data);
      if (!ok) {
        const { lastError } = await getStorage("syncState");
        throw new Error(
          t(
            lastError === TOKEN_EXPIRED_SYNC_ERROR
              ? "error.tokenExpired"
              : rejectedByVSCode(lastError)
                ? "hero.rejected.sub"
                : "error.vscodeUnreachable",
          ),
        );
      }
      return { status: "ok" as const };
    },
  });

  ext().runtime.onInstalled.addListener((details) => {
    logger.info("Extension installed:", details.reason);
    if (details.reason === "install") {
      void setStorage("installedAt", new Date().toISOString());
    }
    // Reinstalar o actualizar mata la alarma: hay que rearmarla.
    void runRefreshCycle().catch(() => {});
  });

  // Al abrir el navegador el service worker despierta aquí: un ciclo inmediato
  // deja la sesión lista antes de que llegue el primer latido de la alarma.
  ext().runtime.onStartup?.addListener(() => {
    void runRefreshCycle().catch((error) => logger.error("Ciclo de arranque fallido:", error));
  });

  // Si el usuario cierra a mano la pestaña que abrimos para renovar, olvidarla.
  ext().tabs.onRemoved.addListener((tabId) => {
    void (async () => {
      const state = await getStorage("refreshState");
      if (state.openedTabId === tabId) {
        await patchStorage("refreshState", { openedTabId: null, openedAt: null });
      }
    })();
  });

  // Lo último, y aislado: mantiene la sesión viva sin que nadie la toque.
  try {
    setupTokenRefresher(sendProfileToVSCode, pollSignOutRequest);
  } catch (error) {
    logger.error("No se pudo arrancar el auto-renovador de token:", error);
  }
});
