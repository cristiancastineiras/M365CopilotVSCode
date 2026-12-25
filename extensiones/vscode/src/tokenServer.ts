import * as http from "http";
import * as crypto from "node:crypto";
import * as vscode from "vscode";
import {
  DEFAULT_TOKEN_SERVER_PORTS,
  PairedRouter,
  type PeerPair,
  HEALTH_ENDPOINT_PATH,
  SIGNOUT_ENDPOINT_PATH,
  TOKEN_ENDPOINT_PATH,
  TOKEN_SERVER_HOST,
  TOKEN_SERVER_PORT,
  sanitizeTokenServerPorts,
  type SignOutReport,
} from "@m365copilot/core";
import {
  type CopilotProfile,
  debug,
  isDeepDebug,
  listenOnTokenServerPort,
  log,
} from "@m365copilot/core/bizchat";
import type { ProfileStore } from "./secrets";
import { t } from "./i18n";

// Orígenes desde los que el userscript puede llegar a correr (mismo conjunto
// que sus `@match`). Cualquier otro origen no recibe cabeceras CORS, así que
// el navegador bloquea la respuesta antes de que una pestaña ajena pueda leer
// o completar la petición: esto es lo único que impide que una web cualquiera
// abierta en el mismo navegador pueda sobrescribir el perfil guardado (con su
// propio `endpoint`) haciendo un POST a este puerto.
const ALLOWED_ORIGINS = new Set([
  "https://www.office.com",
  "https://outlook.office.com",
  "https://teams.microsoft.com",
]);

function isAllowedOrigin(origin: string): boolean {
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const { protocol, hostname } = new URL(origin);
    // La extensión de navegador (WXT) envía desde su propio origen
    // `chrome-extension://<id>` (o `moz-extension://` en Firefox). Una web
    // cualquiera no puede falsificar ese origen, así que es seguro permitirlo.
    if (protocol === "chrome-extension:" || protocol === "moz-extension:") return true;
    return (
      protocol === "https:" &&
      ["cloud.microsoft", "copilot.com"].some(
        (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
      )
    );
  } catch {
    return false;
  }
}

// Un perfil capturado (token + endpoint + plantilla) no debería pasar de
// pocos KB; un body mucho mayor no es un perfil legítimo.
const MAX_BODY_BYTES = 256 * 1024;

// Traza profunda (`m365copilot.debug.deep`): cada petición que llega a este
// puerto —del navegador o de cualquiera— con sus cabeceras, su cuerpo y la
// respuesta. El id enlaza la petición con su respuesta cuando llegan
// intercaladas.
let requestSeq = 0;
const traces = new WeakMap<http.ServerResponse, { readonly scope: string; readonly at: number }>();

function traceRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  if (!isDeepDebug()) return;
  const scope = `http#${++requestSeq}`;
  traces.set(res, { scope, at: Date.now() });
  debug(scope, `← ${req.method} ${req.url}`, () => ({
    from: `${req.socket.remoteAddress}:${req.socket.remotePort}`,
    httpVersion: req.httpVersion,
    headers: req.headers,
  }));
}

/** Escribe la respuesta (JSON si hay `payload`) y la deja en la traza. */
function respond(res: http.ServerResponse, status: number, payload?: unknown): void {
  if (payload === undefined) res.writeHead(status);
  else res.writeHead(status, { "Content-Type": "application/json" });
  res.end(payload === undefined ? undefined : JSON.stringify(payload));
  const trace = traces.get(res);
  if (trace) {
    debug(trace.scope, `→ ${status} (${Date.now() - trace.at} ms)`, () => ({
      headers: res.getHeaders(),
      body: payload,
    }));
  }
}

/**
 * Cierre de sesión pedido desde VS Code y aún sin atender. Se publica en el
 * health-check hasta que la extensión de navegador lo recoge: no podemos
 * llamar al navegador (aquí somos el servidor, no el cliente), así que el
 * canal de ida es dejarlo puesto y que el latido del otro lado lo lea.
 */
export interface PendingSignOut {
  readonly id: string;
  readonly requestedAt: number;
}

/** Lo que el navegador contesta al terminar: el informe de lo que borró. */
export interface SignOutOutcome {
  /** Id de la petición, o null si el cierre lo inició el propio navegador. */
  readonly id: string | null;
  readonly report: SignOutReport | undefined;
}

/**
 * Servidor HTTP local que permite al userscript de Tampermonkey enviar
 * automáticamente el token renovado sin intervención manual del usuario, y
 * por donde se coordina el cierre de sesión completo con el navegador.
 */
export class TokenAutoRefreshServer implements vscode.Disposable {
  private servers: http.Server[] = [];
  private readonly pairedRouter: PairedRouter | null;
  /** Puertos en los que el servidor terminó escuchando (vacío si ninguno). */
  readonly boundPorts: number[] = [];
  private pendingSignOut: PendingSignOut | null = null;
  private readonly signedOut = new vscode.EventEmitter<SignOutOutcome>();
  /** Se dispara cuando el navegador confirma que ya cerró la sesión. */
  readonly onDidSignOut = this.signedOut.event;

  /**
   * @param onTokenReceived called after a profile pushed by the browser has
   * been stored, so the editor can confirm the silent renewal (status bar).
   * @param onTokenRejected called when a pushed profile cannot be used: the
   * browser retries in silence, so without this only the log would say so.
   */
  private readonly store: ProfileStore;
  private readonly onTokenReceived: ((profile: CopilotProfile) => void) | undefined;
  private readonly onTokenRejected: ((reason: string) => void) | undefined;

  constructor(
    store: ProfileStore,
    onTokenReceived?: (profile: CopilotProfile) => void,
    onTokenRejected?: (reason: string) => void,
    pairedPeers?: readonly PeerPair[],
  ) {
    this.store = store;
    this.onTokenReceived = onTokenReceived;
    this.onTokenRejected = onTokenRejected;
    this.pairedRouter = pairedPeers === undefined ? null : new PairedRouter(pairedPeers, async (op, body) => {
      if (op === "pull") {
        const profile = await this.store.get();
        if (!profile) throw new Error("No stored profile");
        return JSON.stringify(profile);
      }
      if (op === "signout") {
        const outcome = await this.acceptSignOut(body);
        return JSON.stringify({status:200,body:{success:true,id:outcome.id}});
      }
      const profile = await this.store.setFromPaste(body);
      this.onTokenReceived?.(profile);
      return JSON.stringify({status:200,body:{success:true,expiresAt:profile.claims?.exp}});
    });
  }

  /**
   * Deja pedido un cierre de sesión completo y devuelve su id. El id es el
   * que viaja en la URL con la que se abre el navegador: el otro lado sólo
   * obedece si coincide con éste, así que una web cualquiera no puede
   * provocar el cierre de sesión enlazando esa URL.
   */
  requestSignOut(): PendingSignOut {
    this.pendingSignOut = { id: crypto.randomUUID(), requestedAt: Date.now() };
    log(t("log.server.signOutRequested", this.pendingSignOut.id));
    debug(
      "http",
      "sign-out request published on /health until the browser picks it up",
      this.pendingSignOut,
    );
    return this.pendingSignOut;
  }

  /** Retira la petición (el usuario canceló, o se agotó la espera). */
  cancelSignOut(id?: string): void {
    if (id && this.pendingSignOut?.id !== id) return;
    if (this.pendingSignOut) debug("http", `pending sign-out ${this.pendingSignOut.id} withdrawn`);
    this.pendingSignOut = null;
  }

  start(): void {
    if (this.servers.length > 0) return;

    // Puertos configurables (`m365copilot.tokenServer.ports`); por defecto el
    // contrato histórico 51827. Un puerto ocupado no tumba los demás.
    const configured = vscode.workspace.getConfiguration("m365copilot").get<unknown>("tokenServer.ports");
    const ports = sanitizeTokenServerPorts(
      Array.isArray(configured) && configured.length > 0 ? configured : DEFAULT_TOKEN_SERVER_PORTS,
    );

    const handler: http.RequestListener = async (req, res) => {
      if (!this.pairedRouter) traceRequest(req, res);
      // GM_xmlhttpRequest (el que usa el userscript) no está sujeto a CORS y
      // normalmente no manda `Origin`, así que esas peticiones legítimas no
      // se ven afectadas por esta comprobación. Lo que sí bloqueamos es que
      // una página cualquiera, vía `fetch`/`XHR` normal desde el navegador,
      // consiga que su petición cross-origin se complete.
      const origin = req.headers.origin;
      const originAllowed = typeof origin === "string" && isAllowedOrigin(origin);
      debug(
        traces.get(res)?.scope ?? "http",
        `origin check:${typeof origin === "string" && origin ? `${origin} → ${originAllowed ? "allowed" : "NOT allowed"}` : "no Origin header (GM_xmlhttpRequest / extension background)"}`,
      );
      if (typeof origin === "string" && origin) {
        res.setHeader("Vary", "Origin");
        if (originAllowed) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        }
      }

      if (req.method === "OPTIONS") {
        respond(res, originAllowed || !origin ? 200 : 403);
        return;
      }

      if(req.method==="POST"&&(req.url==="/pair/probe"||req.url==="/pair/transfer")){
        if(!this.pairedRouter||(origin && !originAllowed)){
          respond(res,403,{success:false,error:"Explicit pairing required"});return;
        }
        try{
          const chunks:Buffer[]=[];let size=0;
          for await(const chunk of req){
            const value=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
            size+=value.length;
            if(size>MAX_BODY_BYTES*2+2048)throw new Error("request too large");
            chunks.push(value);
          }
          const result=await this.pairedRouter.handle(req.url,JSON.parse(Buffer.concat(chunks).toString("utf8")));
          respond(res,200,result);
        }catch{respond(res,403,{success:false,error:"Paired request refused"});}
        return;
      }
      if(this.pairedRouter&&(req.url===TOKEN_ENDPOINT_PATH||req.url===SIGNOUT_ENDPOINT_PATH)){
        respond(res,403,{success:false,error:"Explicit pairing required"});return;
      }
      // Pull side of the token contract: a local backend (m365-copilot-server)
      // with no stored profile GETs /token to fetch the profile stored here
      // instead of waiting for a push. Same origin policy as the POST below: a
      // cross-origin request from a non-allowed origin gets 403 (and no CORS
      // headers, so the browser blocks the response before it can be read).
      // Local processes send no Origin header and are the intended clients.
      if (req.method === "GET" && req.url === TOKEN_ENDPOINT_PATH) {
        if (typeof origin === "string" && origin && !originAllowed) {
          respond(res, 403, { success: false, error: "Origin not allowed" });
          return;
        }
        try {
          const profile = await this.store.get();
          if (!profile) {
            respond(res, 404, { success: false, error: "No profile stored" });
            return;
          }
          debug(traces.get(res)?.scope ?? "http", "serving the stored profile over GET /token");
          respond(res, 200, profile);
        } catch (error) {
          respond(res, 500, { success: false, error: String(error) });
        }
        return;
      }

      if (
        req.method === "POST" &&
        (req.url === TOKEN_ENDPOINT_PATH || req.url === SIGNOUT_ENDPOINT_PATH)
      ) {
        const isSignOut = req.url === SIGNOUT_ENDPOINT_PATH;
        if (typeof origin === "string" && origin && !originAllowed) {
          log(t("log.server.originRejected", req.url ?? "?", origin));
          // API errors stay in English on purpose: they are read by the
          // browser extension / userscript, not shown as UI text.
          respond(res, 403, { success: false, error: "Origin not allowed" });
          return;
        }

        let body = "";
        let tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY_BYTES) {
            tooLarge = true;
            respond(res, 413, { success: false, error: "Payload too large" });
            req.destroy();
          }
        });
        req.on("error", (error) => {
          log(t("log.server.readError", String(error)));
        });
        req.on("end", async () => {
          if (tooLarge) return;
          const trace = traces.get(res);
          if (trace)
            debug(
              trace.scope,
              `← body (${body.length} chars) for ${isSignOut ? "sign-out" : "token"}`,
              body,
            );
          try {
            if (isSignOut) {
              const outcome = await this.acceptSignOut(body);
              respond(res, 200, { success: true, id: outcome.id });
              return;
            }
            const profile = await this.store.setFromPaste(body);
            log(t("log.server.renewed"));
            this.onTokenReceived?.(profile);
            respond(res, 200, {
              success: true,
              expiresAt: profile.claims?.exp,
              user: profile.claims?.upn,
            });
          } catch (error) {
            log(t("log.server.processError", String(error)));
            debug(traces.get(res)?.scope ?? "http", "the body could not be processed", error);
            this.onTokenRejected?.(error instanceof Error ? error.message : String(error));
            respond(res, 400, { success: false, error: String(error) });
          }
        });
        return;
      }

      // Endpoint de health check para que el userscript verifique si VS Code
      // está activo. Lleva además el cierre de sesión pendiente, si hay
      // alguno: es el único canal de ida hacia el navegador.
      if (req.method === "GET" && req.url === HEALTH_ENDPOINT_PATH) {
        respond(res, 200, {
          status: "ok",
          service: "m365-copilot-vscode",
          ports: [...this.boundPorts],
          // Public health is not an authenticated instruction to sign out.
          pendingSignOut: this.pairedRouter ? null : this.pendingSignOut,
        });
        return;
      }

      respond(res, 404);
    };

    if (!this.pairedRouter && ports.length === 1 && ports[0] === TOKEN_SERVER_PORT) {
      const server = http.createServer(handler);
      this.servers.push(server);
      void listenOnTokenServerPort(server).then(result => {
        if (!this.servers.includes(server)) {
          if (result.state === "listening") server.close();
          return;
        }
        for (const skipped of result.skipped) log(t("log.server.portSkipped", skipped.port, skipped.code));
        if (result.state === "listening") {
          this.boundPorts.push(result.port);
          server.on("error", error => log(t("log.server.error", error.message)));
          log(t("log.server.listening", result.port));
          if (result.skipped.length > 0) log(t("log.server.fallback", result.port));
        } else if (result.state === "owned") {
          log(t("log.server.portInUse", result.port));
        } else {
          log(t("log.server.noPort", ports.join(", ")));
        }
      });
      return;
    }
    for (const port of ports) {
      const server = http.createServer(handler);
      this.servers.push(server);
      server.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "EADDRINUSE") {
          log(t("log.server.portInUse", port));
        } else {
          log(t("log.server.error", error.message));
        }
      });
      server.listen(port, this.pairedRouter ? "127.0.0.1" : TOKEN_SERVER_HOST, () => {
        this.boundPorts.push(port);
        log(t("log.server.listening", port));
      });
    }
  }

  /**
   * El navegador confirma que la sesión ya está cerrada. El token guardado
   * aquí se borra también: aunque el comando ya lo había borrado antes de
   * pedirlo, un cierre iniciado desde el navegador (su propio botón) llega
   * sin que este lado sepa nada, y dejar el token vivo sería mentir sobre el
   * estado de la sesión.
   */
  private async acceptSignOut(body: string): Promise<SignOutOutcome> {
    let id: string | null = null;
    let report: SignOutReport | undefined;
    try {
      const parsed = JSON.parse(body || "{}") as { id?: unknown; report?: unknown };
      if (typeof parsed.id === "string" && parsed.id) id = parsed.id;
      if (parsed.report && typeof parsed.report === "object")
        report = parsed.report as SignOutReport;
    } catch {
      // Un cuerpo ilegible no invalida el cierre de sesión: lo que importa
      // es que ocurrió. Se trata como uno sin id ni informe.
    }
    this.cancelSignOut(id ?? undefined);
    await this.store.clear();
    log(t("log.server.signedOut", id ?? "—"));
    debug("http", "the browser confirmed the sign-out", () => ({ id, report }));
    const outcome: SignOutOutcome = { id, report };
    this.signedOut.fire(outcome);
    return outcome;
  }

  dispose(): void {
    this.pairedRouter?.revoke();
    if (this.servers.length > 0) {
      for (const server of this.servers) if (server.listening) server.close();
      this.servers = [];
      this.boundPorts.length = 0;
      log(t("log.server.stopped"));
    }
  }
}
