/**
 * Textos de la extensión de navegador en inglés y español.
 *
 * El nombre y la descripción del manifiesto (lo que se ve en la tienda y en
 * chrome://extensions) van por el i18n nativo del navegador, en
 * `public/_locales/<idioma>/messages.json`. Todo lo demás — popup, mensajes de
 * error del background — sale de aquí: los textos con valores dinámicos
 * («Caduca en 12 min») son mucho más cómodos con `{0}` tipados que con los
 * `placeholders` de messages.json, y así un texto que falte en un idioma es un
 * error de compilación (`es` está tipado contra las claves de `en`).
 */

export type Locale = "en" | "es";

const en = {
  "popup.title": "M365 Copilot for VS Code",
  "art.title": "Connection between Microsoft 365 Copilot and VS Code",
  "hero.needsUser.title": "Sign-in required",
  "hero.needsUser.sub": "Open M365 Copilot and sign in with your account.",
  "hero.noToken.title": "Waiting for a token",
  "hero.noToken.sub": "Open M365 Copilot and send a message.",
  "hero.expired.title": "Renewing the token",
  "hero.expired.sub": "The extension is renewing it by itself.",
  "hero.noVSCode.title": "Token ready",
  "hero.noVSCode.sub": "The configured local receiver is not answering. Start the receiver.",
  "hero.ok.title": "Local receiver connected",
  "hero.ok.sub": "The token syncs automatically.",
  "hero.ok.subPersonal": "The token is sent automatically each time you chat in M365 Copilot.",
  "hero.rejected.title": "VS Code rejected the token",
  "hero.rejected.sub": "Update the M365 Copilot extension in VS Code and reload the window.",
  "row.account": "Account",
  "account.none": "—",
  "account.personal": "Personal",
  "account.enterprise": "Work or school",
  "row.token": "Token",
  "row.vscode": "Local receiver",
  "row.server": "Server token",
  "server.none": "No server",
  "server.ok": "Accepted (:{0})",
  "server.rejected": "Rejected — chat on the web to renew",
  "server.noProfile": "No token stored",
  "row.renewal": "Renewal",
  "token.none": "Not captured",
  "token.expired": "Expired",
  "token.expiresIn": "Expires in {0} min",
  "token.active": "Active",
  "vscode.connected": "Connected",
  "vscode.disconnected": "Not connected",
  "vscode.rejected": "Rejected the token",
  "vscode.checking": "Checking…",
  "refresh.none": "Automatic",
  "refresh.personal": "When you chat on the web",
  "refresh.captured": "Token renewed",
  "refresh.rescan": "Looking for a new token…",
  "refresh.reload": "Reloading M365…",
  "refresh.open": "Opening M365…",
  "refresh.wait": "Retrying shortly",
  "refresh.needsUser": "Sign in to M365",
  "button.send": "Send to local receivers",
  "button.sent": "✓ Sent to VS Code",
  "button.copyToken": "Copy token",
  "button.copyProfile": "Copy profile",
  "button.copied": "✓ Copied",
  "button.renew": "Renew now",
  "button.openM365": "Open M365 Copilot",
  "button.openDashboard": "Open local dashboard",
  "button.pause": "Pause extension",
  "button.resume": "Resume extension",
  "hero.paused.title": "Extension paused",
  "hero.paused.sub": "Token capture, renewal and sync are disabled.",
  "button.signOut": "Sign out of Microsoft",
  "button.signOut.confirm": "Delete the session and sign in again",
  "button.signOut.running": "Signing out…",
  "signOut.warning":
    "Deletes the Microsoft cookies and site data of this browser (M365 Copilot, Outlook, Teams, Office…), " +
    "closes the session on Microsoft’s side and asks you to sign in again. It is the only way to get a " +
    "genuinely new token: without it, M365 renews the old session in silence.",
  "footer.captured": "Captured {0}",
  "time.justNow": "just now",
  "time.minutesAgo": "{0} min ago",
  "time.hoursAgo": "{0} h ago",
  "error.title": "Something went wrong",
  "error.noProfile": "No profile has been captured yet. Open M365 Copilot and send a message.",
  "error.noToken": "No token has been captured yet. Open M365 Copilot and send a message.",
  "error.tokenExpired": "The saved token has expired. Press “Renew now”.",
  "error.vscodeUnreachable":
    "VS Code is not answering. Is it open with the M365 Copilot extension enabled?",
  "error.signOutNotRequested":
    "This sign-out was not requested from VS Code, so it was refused. Use the extension’s own button, " +
    "or run “M365 Copilot: Sign out and sign in again” in VS Code.",
  "settings.title": "Settings",
  "settings.localServer":"Enable local Server credential refresh",
  "settings.localServer.port":"Local receiver ports",
  "settings.localServer.hint":"Comma-separated loopback receiver ports. Only recognized receivers in this list receive credentials; leave empty to disable synchronization.",
  "settings.localServer.invalid":"Ports must be integers between 1024 and 65535.",
  "detected.title":"Detected model menu",
  "detected.included":"Included menu",
  "detected.paid":"Paid menu",
  "detected.menu":"Menu {0}",
  "detected.cached":"Cached account observation; current availability is not verified.",
  "detected.auto":"{0} (Auto routing mode)",
  "detected.status.success":"Observed menu",
  "detected.status.empty":"Observed empty menu",
  "detected.status.failed":"Menu detection failed",
  "detected.status.not_applicable":"Not applicable",
  "detected.unknown":"No current account menu observation. Availability unknown.",
  "detected.requestTone":"Last browser-requested tone: {0} (not a catalog or backend identity proof).",
  "detected.readOnly":"Read-only observations. Select and configure models in the Server or VS Code.",
  "settings.save": "Save settings",
  "settings.saved": "✓ Settings saved",
  "settings.close": "Back",
};

const es: Record<keyof typeof en, string> = {
  "popup.title": "M365 Copilot para VS Code",
  "art.title": "Conexión entre Microsoft 365 Copilot y VS Code",
  "hero.needsUser.title": "Hace falta iniciar sesión",
  "hero.needsUser.sub": "Abre M365 Copilot y entra con tu cuenta.",
  "hero.noToken.title": "Esperando token",
  "hero.noToken.sub": "Abre M365 Copilot y escribe un mensaje.",
  "hero.expired.title": "Renovando token",
  "hero.expired.sub": "La extensión lo está renovando sola.",
  "hero.noVSCode.title": "Token listo",
  "hero.noVSCode.sub": "Ningún receptor local responde (VS Code en 51827, m365-copilot-server en 51829). Inicia uno.",
  "hero.ok.title": "Conectado con VS Code",
  "hero.ok.sub": "El token se sincroniza automáticamente.",
  "hero.ok.subPersonal": "El token se envía solo cada vez que chateas en M365 Copilot.",
  "hero.rejected.title": "VS Code rechazó el token",
  "hero.rejected.sub": "Actualiza la extensión M365 Copilot en VS Code y recarga la ventana.",
  "row.account": "Cuenta",
  "account.none": "—",
  "account.personal": "Personal",
  "account.enterprise": "Profesional",
  "row.token": "Token",
  "row.vscode": "VS Code",
  "row.server": "Token en el servidor",
  "server.none": "Sin servidor",
  "server.ok": "Aceptado (:{0})",
  "server.rejected": "Rechazado: chatea en la web para renovar",
  "server.noProfile": "Sin token guardado",
  "row.renewal": "Renovación",
  "token.none": "Sin capturar",
  "token.expired": "Caducado",
  "token.expiresIn": "Caduca en {0} min",
  "token.active": "Activo",
  "vscode.connected": "Conectado",
  "vscode.disconnected": "Sin conexión",
  "vscode.rejected": "Rechazó el token",
  "vscode.checking": "Comprobando…",
  "refresh.none": "Automática",
  "refresh.personal": "Al chatear en la web",
  "refresh.captured": "Token renovado",
  "refresh.rescan": "Buscando token nuevo…",
  "refresh.reload": "Recargando M365…",
  "refresh.open": "Abriendo M365…",
  "refresh.wait": "Reintentando en breve",
  "refresh.needsUser": "Inicia sesión en M365",
  "button.send": "Enviar a receptores locales",
  "button.sent": "✓ Enviado a VS Code",
  "button.copyToken": "Copiar token",
  "button.copyProfile": "Copiar perfil",
  "button.copied": "✓ Copiado",
  "button.renew": "Renovar ahora",
  "button.openM365": "Abrir M365 Copilot",
  "button.openDashboard": "Abrir panel local",
  "button.pause": "Pausar extensión",
  "button.resume": "Reanudar extensión",
  "hero.paused.title": "Extensión pausada",
  "hero.paused.sub": "La captura, renovación y sincronización del token están desactivadas.",
  "button.signOut": "Cerrar sesión de Microsoft",
  "button.signOut.confirm": "Borrar la sesión y volver a entrar",
  "button.signOut.running": "Cerrando la sesión…",
  "signOut.warning":
    "Borra las cookies y los datos de las webs de Microsoft en este navegador (M365 Copilot, Outlook, " +
    "Teams, Office…), cierra la sesión también en el servidor de Microsoft y te la vuelve a pedir. Es la " +
    "única forma de conseguir un token nuevo de verdad: si no, M365 renueva la sesión de siempre en silencio.",
  "footer.captured": "Capturado {0}",
  "time.justNow": "hace un momento",
  "time.minutesAgo": "hace {0} min",
  "time.hoursAgo": "hace {0} h",
  "error.title": "Algo salió mal",
  "error.noProfile":
    "Todavía no se ha capturado ningún perfil. Abre M365 Copilot y envía un mensaje.",
  "error.noToken": "Todavía no se ha capturado ningún token. Abre M365 Copilot y envía un mensaje.",
  "error.tokenExpired": "El token guardado ha caducado. Pulsa «Renovar ahora».",
  "error.vscodeUnreachable":
    "VS Code no responde. ¿Está abierto con la extensión M365 Copilot activa?",
  "error.signOutNotRequested":
    "Este cierre de sesión no lo ha pedido VS Code, así que se ha rechazado. Usa el botón de la propia " +
    "extensión o ejecuta «M365 Copilot: Cerrar sesión y volver a entrar» en VS Code.",
  "settings.title":"Ajustes",
  "settings.localServer":"Activar renovación de credenciales del servidor local",
  "settings.localServer.port":"Puertos del receptor local",
  "settings.localServer.hint":"Puertos separados por comas. Solo reciben credenciales los receptores locales reconocidos en esta lista; déjala vacía para desactivar la sincronización.",
  "settings.localServer.invalid":"Los puertos deben ser enteros entre 1024 y 65535.",
  "detected.title":"Menú de modelos detectado",
  "detected.included":"Menú incluido",
  "detected.paid":"Menú de pago",
  "detected.menu":"Menú {0}",
  "detected.cached":"Observación de cuenta en caché; disponibilidad actual no verificada.",
  "detected.auto":"{0} (modo de enrutamiento automático)",
  "detected.status.success":"Menú observado",
  "detected.status.empty":"Menú vacío observado",
  "detected.status.failed":"No se detectó el menú",
  "detected.status.not_applicable":"No aplicable",
  "detected.unknown":"No hay observación del menú de esta cuenta. Disponibilidad desconocida.",
  "detected.requestTone":"Último tono solicitado en el navegador: {0} (no prueba el catálogo ni la identidad del modelo).",
  "detected.readOnly":"Observaciones de solo lectura. Selecciona y configura modelos en el servidor o VS Code.",
  "settings.save": "Guardar ajustes",
  "settings.saved": "✓ Ajustes guardados",
  "settings.close": "Volver",
};

export type MessageKey = keyof typeof en;

const CATALOGS: Readonly<Record<Locale, Readonly<Record<MessageKey, string>>>> = { en, es };

/** Idioma de la interfaz del navegador: español para cualquier variante, inglés si no. */
export function detectLocale(): Locale {
  let language = "";
  try {
    language = typeof chrome !== "undefined" ? (chrome.i18n?.getUILanguage?.() ?? "") : "";
  } catch {
    /* fuera del contexto de extensión (tests) */
  }
  if (!language && typeof navigator !== "undefined") language = navigator.language ?? "";
  return language.toLowerCase().startsWith("es") ? "es" : "en";
}

let current: Locale | undefined;

export function getLocale(): Locale {
  current ??= detectLocale();
  return current;
}

export function t(key: MessageKey, ...args: readonly (string | number)[]): string {
  const template = CATALOGS[getLocale()][key] ?? en[key];
  return template.replace(/\{(\d+)\}/g, (placeholder, index: string) => {
    const value = args[Number(index)];
    return value === undefined ? placeholder : String(value);
  });
}
