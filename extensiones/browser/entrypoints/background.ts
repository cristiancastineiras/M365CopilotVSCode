import {
  accountKind,
  isTokenUsable,
  profileFromCapture,
  rejectedByVSCode,
  supersedesCapture,
  tokenStamp,
  type CopilotProfile,
} from "@m365copilot/core";
import {CredentialDeliveryFence,localServerRequest,discoverLocalReceivers,postDiscoveredReceivers} from "@/utils/receiver";
import { ext } from "@/utils/api";
import { registerHandlers } from "@/utils/messaging";
import {
  EMPTY_REFRESH_STATE,
  getStorage, readCredentialSyncState, readCredentialSettings,
  patchStorage,
  setStorage,
  clearCurrentProfileVerified,
  readCaptureCutoff,
  advanceLocalCaptureCutoff,
  isFreshCapture,
  profileFingerprint,
  uncertainProfileFingerprints,
} from "@/utils/storage";
import { hardResetMicrosoftSession, type HardResetReport } from "@/utils/hardReset";

import { buildTokenPayload } from "@/utils/syncPayload";
import {currentObservedGroups,type ObservedModelGroup} from "@/utils/detectedModels";
import { logger } from "@/utils/logger";
import { t } from "@/utils/i18n";
import {
  describeMinutesLeft,
  forceRefreshNow,
  onTokenCaptured,
  runRefreshCycle,
  setupTokenRefresher,
} from "@/utils/tokenRefresher";

/** `syncState.lastError` when the stored token had already expired (not sent). */
const TOKEN_EXPIRED_SYNC_ERROR = "token-expired";

export default defineBackground(() => {
  logger.info("M365 Copilot Background Script loaded", { id: ext().runtime.id });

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

    try { await patchStorage("syncState", { lastSyncAttemptAt: Date.now() }); } catch { return false; }

    if (!isTokenUsable(profile)) {
      logger.warn("El token guardado ya caducó: no se envía a VS Code");
      await patchStorage("syncState", { lastError: TOKEN_EXPIRED_SYNC_ERROR }).catch(()=>undefined);
      return false;
    }

    try {
      const settings = await readCredentialSettings();
      if (!isFreshCapture(capturedAt,await readCaptureCutoff()))
        throw new Error("Stale or invalid local profile capture. Refresh required.");
      const receivers=await discoverLocalReceivers(settings.receiver.ports);
      if(!receivers.length)throw new Error("No configured local receiver responded to health discovery.");
      const fingerprint=await profileFingerprint(profile.accessToken);
      const latestStore=await getStorage("currentProfile");
      if(latestStore?.accessToken!==profile.accessToken||latestStore?.capturedAt!==capturedAt)return false;
      const unknown=uncertainProfileFingerprints(await readCredentialSyncState());
      if(!unknown||unknown.length>=128||unknown.includes(fingerprint))
        throw new Error("Prior credential delivery unconfirmed; refresh the token instead of replaying.");
      await patchStorage("syncState",{uncertainTokenFingerprints:[...unknown,fingerprint]});
      if(!uncertainProfileFingerprints(await readCredentialSyncState())?.includes(fingerprint))
        throw new Error("Credential delivery reservation could not be verified.");
      const replies=await postDiscoveredReceivers(receivers,"/token",JSON.stringify(buildTokenPayload(profile)),async port=>(await readCredentialSettings()).receiver.ports.includes(port));
      const definitive=replies.every(({response})=>response!==null&&(response.ok||response.status>=400&&response.status<500&&response.status!==408));
      if(definitive)await patchStorage("syncState",{uncertainTokenFingerprints:unknown});
      if(!replies.some(({response})=>response?.ok))throw new Error("No configured receiver confirmed the profile.");
      logger.info("Profile delivered to configured local receiver(s)");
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
      await patchStorage("syncState", { lastError: message }).catch(()=>undefined);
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
      modelDiscovery?:unknown;
      modelDiscoverySource?:unknown;
    } | null;
  }

  async function readServerStatus(): Promise<{
    port: number;
    configured: boolean;
    usable: boolean;
    rejected: boolean;
    expiresInMinutes: number | null;
    capturedAt: string | null;
    modelDiscovery:ObservedModelGroup[];
    modelDiscoverySource:"live"|"cached"|null;
  } | null> {
    try {
      const settings = await getStorage("settings");
      const receivers=await discoverLocalReceivers(settings.receiver.ports);
      // Prefer the standalone Server's observed menu when present, without
      // confusing a successful VS Code health check with a model catalog.
      for(const receiver of receivers.sort((a,b)=>Number(b.service==="m365-copilot-server")-Number(a.service==="m365-copilot-server"))){
        try{
          const res=await localServerRequest([receiver.port],"/status");
          if(!res?.ok)continue;
          const body=(await res.json()) as ServerStatus;
          const p=body.profile??null;
          return {port:receiver.port,configured:p?.configured??false,
            usable:p?.usable??false,rejected:p?.rejected??false,
            expiresInMinutes:p?.expiresInMinutes??null,capturedAt:p?.capturedAt??null,
            modelDiscovery:currentObservedGroups(p,(await getStorage("currentProfile"))?.capturedAt),
            modelDiscoverySource:p?.modelDiscoverySource==="cached"?"cached":p?.modelDiscoverySource==="live"?"live":null};
        }catch{/* next explicitly configured status source */}
      }
      return null;
    } catch {
      return null;
    }
  }

  async function readHealth(): Promise<Health | null> {
    try {
      const settings = await getStorage("settings");
      const receivers=await discoverLocalReceivers(settings.receiver.ports);
      return receivers.length?{status:"ok"}:null;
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
  async function reportSignOutToServer(id:string,report:HardResetReport):Promise<void> {
    try {
      const settings=await readCredentialSettings();
      const receivers=await discoverLocalReceivers(settings.receiver.ports);
      const results=await postDiscoveredReceivers(receivers,"/signout",JSON.stringify({id,report}),async port=>(await readCredentialSettings()).receiver.ports.includes(port));
      if(!results.length||results.some(result=>!result.response?.ok))throw new Error("Sign-out not confirmed");
    } catch {
      const message="Local M365 Server sign-out unconfirmed; local browser reset may have completed.";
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
    // Persist the local freshness barrier before clearing the captured profile.
    await advanceLocalCaptureCutoff();
    await clearCurrentProfileVerified();
    await setStorage("lastSyncedAt", null);
    await setStorage("hasEverCaptured", false);
    await setStorage("refreshState", {
      ...EMPTY_REFRESH_STATE,
      lastAction: "needsUser",
      lastReason: "sesión cerrada a petición",
    });
    await patchStorage("syncState",{syncedTokenExp:null,lastSyncAttemptAt:null,lastError:null});
    if (requestId) await setStorage("handledSignOutId", requestId);

    const report = await hardResetMicrosoftSession({ driveTabId: options.driveTabId ?? null });
    // Captures generated during logout are also stale.
    await advanceLocalCaptureCutoff();
    await reportSignOutToServer(requestId??crypto.randomUUID(),report);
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
  registerHandlers({
    PING: () => ({ status: "pong" as const }),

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
        if (!isFreshCapture(data?.capturedAt,await readCaptureCutoff())) {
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
      const settings=await getStorage("settings");
      if(settings.receiver.ports.length>0){
        const data=await getStorage("currentProfile");
        if(buildProfile(data))await sendProfileToVSCode(data);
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
    void (async()=>{
      if(details.reason==="install")await setStorage("installedAt",new Date().toISOString());
      if(details.reason==="update"){
        // Keep currentProfile and account/session intact. Only migrate local
        // preferences and invalidate the previous receiver's sync indication.
        await setStorage("settings",await readCredentialSettings());
        await setStorage("lastSyncedAt",null);
        await patchStorage("syncState",{syncedTokenExp:null,lastSyncAttemptAt:null,lastError:null});
      }
      await runRefreshCycle();
    })().catch(()=>{});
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
