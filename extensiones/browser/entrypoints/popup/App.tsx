import { useCallback, useEffect, useState } from "react";
import {
  connectionState,
  M365_CHAT_URL,
  rejectedByVSCode,
  type AccountKind,
} from "@m365copilot/core";
import { ext } from "@/utils/api";
import { sendMessage } from "@/utils/messaging";
import {lastObservedRequestTone,type ObservedModelGroup} from "@/utils/detectedModels";
import { getLocale, t, type MessageKey } from "@/utils/i18n";
import { StatusRow, type Tone } from "./components/StatusRow";
import { ConnectionArt } from "./components/ConnectionArt";

import { SettingsPanel } from "./components/SettingsPanel";

interface ServerStatus {
  port: number;
  configured: boolean;
  usable: boolean;
  rejected: boolean;
  expiresInMinutes: number | null;
  capturedAt: string | null;
  modelDiscovery: ObservedModelGroup[];
}

interface ProfileState {
  hasToken: boolean;
  minutesLeft: number | null;
  capturedAt: string | null;
  /** Última acción del auto-renovador (ver utils/refreshPolicy.ts). */
  refreshAction: string | null;
  kind: AccountKind | null;
  /** VS Code contesta, pero no aceptó el último envío. */
  rejected: boolean;
  /** Estado del perfil en el backend local (m365-copilot-server), si responde. */
  server: ServerStatus | null;
  requestedTone:string|null;
}

const EMPTY: ProfileState = {
  hasToken: false,
  minutesLeft: null,
  capturedAt: null,
  refreshAction: null,
  kind: null,
  rejected: false,
  server: null,
  requestedTone:null,
};

/** Qué está haciendo el auto-renovador, en un par de palabras, y con qué color. */
const REFRESH: Record<string, { label: MessageKey; tone: Tone }> = {
  none: { label: "refresh.none", tone: "ok" },
  captured: { label: "refresh.captured", tone: "ok" },
  rescan: { label: "refresh.rescan", tone: "warn" },
  reload: { label: "refresh.reload", tone: "warn" },
  open: { label: "refresh.open", tone: "warn" },
  wait: { label: "refresh.wait", tone: "warn" },
  needsUser: { label: "refresh.needsUser", tone: "bad" },
};

type VSCode = "unknown" | "connected" | "disconnected";

export default function App() {
  const [profile, setProfile] = useState<ProfileState>(EMPTY);
  const [vscode, setVscode] = useState<VSCode>("unknown");
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  /** El cierre de sesión se confirma en el propio botón, sin diálogo nativo. */
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  /** Panel de ajustes (⚙): sustituye a la vista principal mientras está abierto. */
  const [showSettings, setShowSettings] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const status = await sendMessage("GET_STATUS", undefined);
      const store = status.profile || {};
      setPaused(status.paused);
      setProfile({
        hasToken: Boolean(store.accessToken),
        minutesLeft: status.minutesLeft,
        capturedAt: store.capturedAt || null,
        refreshAction: status.refreshState.lastAction,
        kind: status.accountKind,
        rejected: rejectedByVSCode(status.syncState.lastError),
        server: await sendMessage("GET_SERVER_STATUS", undefined),
        requestedTone:lastObservedRequestTone(store),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    try {
      const { connected } = await sendMessage("CHECK_VSCODE", undefined);
      setVscode(connected ? "connected" : "disconnected");
    } catch {
      setVscode("disconnected");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(refresh, 15000);
    return () => clearInterval(id);
  }, [refresh]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // El token de una cuenta personal va cifrado y no dice de quién es: VS Code
  // necesita el perfil entero.
  const copyCredentials = () =>
    run(async () => {
      const text =
        profile.kind === "personal"
          ? (await sendMessage("COPY_PROFILE", undefined)).text
          : (await sendMessage("COPY_TOKEN", undefined)).token;
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });

  const send = () =>
    run(async () => {
      await sendMessage("SEND_TO_VSCODE", undefined);
      setVscode("connected");
      setSent(true);
      setTimeout(() => setSent(false), 2000);
    });

  /** Sin token no hay nada que enviar: lo útil es ir a M365 Copilot a capturarlo. */
  const openM365 = () =>
    run(async () => {
      await ext().tabs.create({ url: M365_CHAT_URL });
      window.close();
    });

  /** Fuerza el ciclo de renovación ya, sin esperar al latido ni al backoff. */
  const renew = () =>
    run(async () => {
      await sendMessage("FORCE_REFRESH", undefined);
      // La captura llega de forma asíncrona (re-escaneo o recarga de la
      // pestaña): se refresca un par de veces para reflejarla sin cerrar.
      await refresh();
      setTimeout(() => void refresh(), 3000);
    });

  const togglePause = () =>
    run(async () => {
      const { paused: next } = await sendMessage("SET_PAUSED", !paused);
      setPaused(next);
      await refresh();
    });

  /**
   * Cierre de sesión completo: borra cookies, caché de MSAL y almacenamiento
   * de las webs de Microsoft, y deja al usuario en el login. No se espera el
   * informe: el borrado activa la pestaña de M365, y al perder el foco este
   * popup se cierra solo.
   */
  const signOut = () =>
    run(async () => {
      if (!confirmSignOut) {
        setConfirmSignOut(true);
        return;
      }
      await sendMessage("HARD_RESET", { requestId: null });
      setConfirmSignOut(false);
      window.close();
    });

  const expired = profile.minutesLeft !== null && profile.minutesLeft <= 0;
  const needsUser = profile.refreshAction === "needsUser";
  const rejected = profile.rejected && vscode === "connected" && profile.hasToken && !expired;
  const hero = paused
    ? { title: t("hero.paused.title"), sub: t("hero.paused.sub"), busy: false }
    : rejected
      ? { title: t("hero.rejected.title"), sub: t("hero.rejected.sub"), busy: false }
      : deriveHero(profile.hasToken, expired, vscode, needsUser, profile.kind);
  const artState = paused
    ? "warning"
    : connectionState({
        hasToken: profile.hasToken,
        expired,
        vscodeConnected: vscode === "connected",
        needsUser: needsUser || rejected,
      });
  const token = tokenStatus(profile.hasToken, expired, profile.minutesLeft);
  const vsc = rejected
    ? { tone: "bad" as const, label: t("vscode.rejected") }
    : vscodeStatus(vscode);
  const serverStatus = serverRowStatus(profile.server);
  // Una cuenta personal no se renueva sola: el token nuevo llega cuando se chatea.
  const renewal: { label: MessageKey; tone: Tone } =
    profile.kind === "personal"
      ? { label: "refresh.personal", tone: "neutral" }
      : (REFRESH[profile.refreshAction ?? "none"] ?? REFRESH.none!);
  // El botón grande es siempre el paso siguiente: sin token o sin sesión,
  // abrir M365 Copilot; con el token caducado, renovarlo (enviarlo fallaría);
  // si no, enviarlo. El secundario no repite el principal.
  const primary = !profile.hasToken || needsUser ? "open" : expired ? "renew" : "send";

  return (
    <main className="app">
      <div className="topbar">
        <button
          className="icon-button"
          title={t("settings.title")}
          aria-label={t("settings.title")}
          aria-pressed={showSettings}
          onClick={() => setShowSettings((v) => !v)}
        >
          ⚙
        </button>
      </div>

      {showSettings ? (
        <SettingsPanel onClose={() => setShowSettings(false)} />
      ) : (
        <>
      <section className="hero">
        <ConnectionArt state={artState} />
        <h1 className="title" data-busy={hero.busy || undefined}>
          {hero.title}
        </h1>
        <p className="subtitle">{hero.sub}</p>
      </section>

      <dl className="list">
        <StatusRow
          label={t("row.account")}
          tone={profile.kind ? "ok" : "neutral"}
          value={t(
            profile.kind === "personal"
              ? "account.personal"
              : profile.kind === "enterprise"
                ? "account.enterprise"
                : "account.none",
          )}
        />
        <StatusRow label={t("row.token")} tone={token.tone} value={token.label} />
        <StatusRow label={t("row.vscode")} tone={vsc.tone} value={vsc.label} />
        <StatusRow
          label={t("row.server")}
          tone={serverStatus.tone}
          value={serverStatus.label}
        />
        <StatusRow label={t("row.renewal")} tone={renewal.tone} value={t(renewal.label)} />
      </dl>

      <section className="panel" aria-label={t("detected.title")}>
        <h2 className="panel-title">{t("detected.title")}</h2>
        {profile.server?.capturedAt===profile.capturedAt&&profile.server?.usable&&profile.server.modelDiscovery.length>0
          ? profile.server.modelDiscovery.map(group=><div key={group.lane} className="field">
              <span className="label">{t(group.lane==="included"?"detected.included":"detected.paid")}</span>
              <span className="hint">{group.source} · {group.scenario} · {new Date(group.observedAt).toLocaleString()}</span>
              {group.selectors.length>0?<ul>{group.selectors.map(id=><li key={id}>{id}</li>)}</ul>
                :<span className="hint">{t(`detected.status.${group.status}`)}</span>}
            </div>)
          : <p className="hint">{t("detected.unknown")}</p>}
        {profile.requestedTone&&<p className="hint">{t("detected.requestTone",profile.requestedTone)}</p>}
        <p className="hint">{t("detected.readOnly")}</p>
      </section>

      {error && (
        <div className="message" role="alert">
          <ErrorIcon />
          <span>{error}</span>
        </div>
      )}

      <div className="actions">
        {primary === "open" && (
          <button className="button primary" disabled={busy} onClick={openM365}>
            {t("button.openM365")}
          </button>
        )}
        {primary === "renew" && (
          <button className="button primary" disabled={busy} onClick={renew}>
            {t("button.renew")}
          </button>
        )}
        {primary === "send" && (
          <button className={`button ${sent ? "done" : "primary"}`} disabled={busy} onClick={send}>
            {t(sent ? "button.sent" : "button.send")}
          </button>
        )}
        <div className="actions-row">
          <button
            className={`button ${copied ? "done" : ""}`}
            disabled={!profile.hasToken || expired || busy}
            onClick={copyCredentials}
          >
            {t(
              copied
                ? "button.copied"
                : profile.kind === "personal"
                  ? "button.copyProfile"
                  : "button.copyToken",
            )}
          </button>
          {primary === "renew" ? (
            <button className="button" disabled={busy} onClick={openM365}>
              {t("button.openM365")}
            </button>
          ) : (
            <button className="button" disabled={busy} onClick={renew}>
              {t("button.renew")}
            </button>
          )}
        </div>
      </div>

      <div className="actions">
        <button className="button subtle" disabled={busy} onClick={togglePause}>
          {t(paused ? "button.resume" : "button.pause")}
        </button>
      </div>

      <div className="actions">
        {confirmSignOut && (
          <p className="note" role="status">
            {t("signOut.warning")}
          </p>
        )}
        <button
          className={`button ${confirmSignOut ? "danger" : "subtle"}`}
          disabled={busy}
          onClick={signOut}
        >
          {busy && confirmSignOut
            ? t("button.signOut.running")
            : t(confirmSignOut ? "button.signOut.confirm" : "button.signOut")}
        </button>
      </div>

      {profile.capturedAt && (
        <footer className="footer">{t("footer.captured", relativeTime(profile.capturedAt))}</footer>
      )}
        </>
      )}
    </main>
  );
}

/* ------------------------------------------------------------- helpers */

function deriveHero(
  hasToken: boolean,
  expired: boolean,
  vscode: VSCode,
  needsUser: boolean,
  kind: AccountKind | null,
): { title: string; sub: string; busy: boolean } {
  // El auto-renovador agotó sus intentos: esto sí necesita al usuario.
  if (needsUser)
    return { title: t("hero.needsUser.title"), sub: t("hero.needsUser.sub"), busy: false };
  if (!hasToken) return { title: t("hero.noToken.title"), sub: t("hero.noToken.sub"), busy: true };
  if (expired) return { title: t("hero.expired.title"), sub: t("hero.expired.sub"), busy: true };
  if (vscode !== "connected")
    return { title: t("hero.noVSCode.title"), sub: t("hero.noVSCode.sub"), busy: false };
  return {
    title: t("hero.ok.title"),
    sub: t(kind === "personal" ? "hero.ok.subPersonal" : "hero.ok.sub"),
    busy: false,
  };
}

function tokenStatus(
  hasToken: boolean,
  expired: boolean,
  minutesLeft: number | null,
): { tone: Tone; label: string } {
  if (!hasToken) return { tone: "neutral", label: t("token.none") };
  if (expired) return { tone: "warn", label: t("token.expired") };
  if (minutesLeft !== null) return { tone: "ok", label: t("token.expiresIn", minutesLeft) };
  return { tone: "ok", label: t("token.active") };
}

function vscodeStatus(vscode: VSCode): { tone: Tone; label: string } {
  if (vscode === "connected") return { tone: "ok", label: t("vscode.connected") };
  if (vscode === "disconnected") return { tone: "bad", label: t("vscode.disconnected") };
  return { tone: "neutral", label: t("vscode.checking") };
}

/**
 * Fila del backend local (m365-copilot-server): distingue «el receptor
 * responde» de «el servidor acepta el token ahora mismo», que es lo que de
 * verdad importa — un token caducado deja el receptor «conectado» pero
 * inservible.
 */
function serverRowStatus(server: ServerStatus | null): { tone: Tone; label: string } {
  if (!server) return { tone: "neutral", label: t("server.none") };
  if (server.rejected || (server.configured && !server.usable))
    return { tone: "bad", label: t("server.rejected") };
  if (!server.configured) return { tone: "warn", label: t("server.noProfile") };
  const age = server.capturedAt ? ` · ${relativeTime(server.capturedAt)}` : "";
  return { tone: "ok", label: t("server.ok", String(server.port)) + age };
}

/** Icono «ErrorCircle» al estilo Fluent, 16 px. */
function ErrorIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path d="M8 4.5v4.2M8 11.2v.1" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff) || diff < 0) return t("time.justNow");
  const min = Math.floor(diff / 60000);
  if (min < 1) return t("time.justNow");
  if (min < 60) return t("time.minutesAgo", min);
  const h = Math.floor(min / 60);
  if (h < 24) return t("time.hoursAgo", h);
  return new Date(iso).toLocaleDateString(getLocale());
}
