# M365 Copilot — extensión de navegador

[![Firefox Add-ons](https://img.shields.io/amo/v/microsoft-365-copilot-vs-code?label=Firefox%20Add-ons&logo=firefoxbrowser&logoColor=white&color=0f6cbd)](https://addons.mozilla.org/firefox/addon/microsoft-365-copilot-vs-code/)

[English](README.md) · **Español**

Compañera de la extensión [M365 Copilot para VS Code](../vscode). Captura el
token de tu sesión de **Microsoft 365 Copilot** en la web de M365 y lo mantiene
sincronizado con VS Code, para que nunca tengas que copiar y pegar un token a
mano.

- **Captura:** en `m365.cloud.microsoft` (y en páginas de Office/Outlook/Teams),
  un content script que corre en la página lee el token que ya usa la web
  (URL del WebSocket, cabeceras de las peticiones y caché de MSAL).
- **Sincronización:** el background lo envía al servidor local de la extensión
  de VS Code (`http://localhost:51827/token`) y lo reenvía si VS Code arranca
  después. Si VS Code no pudo abrir ese puerto (Windows reserva rangos de
  puertos para Hyper-V, WSL2 y Docker), escucha en el `41827` o el `31827`, y
  el background lo encuentra preguntando a `/health` en los tres puertos.
- **Renovación:** unos 12 minutos antes de que caduque, pide uno nuevo a la
  pestaña de M365, después recarga esa pestaña y, si no hay ninguna, abre una en
  segundo plano — con backoff, y un badge rojo cuando hace falta que inicies
  sesión.

El popup — claro y limpio, en Segoe UI y con el aspecto de Windows 11 — muestra
una ilustración animada **M365 → VS Code**: entre los logos, una señal de tres
anillos gira mientras busca el token y a VS Code, y se convierte en una señal que
apunta a VS Code cuando conecta (VS Code sigue en gris hasta entonces). Debajo,
el estado del token, de la conexión con VS Code y de la renovación, y un botón
principal que siempre es el paso siguiente (**Abrir M365 Copilot**, **Renovar
ahora** o **Enviar a VS Code**) más **Copiar token**. La lógica de captura y la ilustración viven en
`@m365copilot/core` y las comparte el userscript de Tampermonkey, así que los
dos se comportan igual. Está disponible en **inglés y español** (según el idioma del
navegador), igual que el nombre y la descripción de la extensión.

## Instalación

La extensión ya no está en la Chrome Web Store. Una copia instalada desde ahí
ya no recibe actualizaciones: quítala y usa una de las dos formas para Chromium
de abajo.

**Firefox:** instálala desde
[Firefox Add-ons](https://addons.mozilla.org/firefox/addon/microsoft-365-copilot-vs-code/).
Se actualiza sola: cada versión llega en cuanto la tienda termina de revisarla.

**Chrome, Edge, Brave y otros navegadores Chromium**, de una de estas dos formas:

- **El userscript de Tampermonkey (recomendado).** Hace lo mismo y se actualiza
  solo.
  1. Instala [Tampermonkey](https://www.tampermonkey.net/).
  2. Déjale ejecutar scripts: clic derecho en su icono → _Gestionar extensión_ →
     activa _Permitir secuencias de comandos del usuario_. Si tu navegador no
     tiene ese interruptor, activa el _Modo Desarrollador_ en
     `chrome://extensions` (`edge://extensions`). Sin esto, el script se instala
     pero nunca se ejecuta.
  3. Abre
     [el userscript](https://raw.githubusercontent.com/cristiancastineiras/M365CopilotVSCode/main/extensiones/vscode/m365copilot-token.user.js)
     y confirma la instalación.
- **El `.zip` de la extensión.** Se carga a mano y no se actualiza solo.
  1. Descarga `m365-copilot-vscode-extension-chrome.zip` (`-edge.zip` para Edge)
     de la última
     [release](https://github.com/cristiancastineiras/M365CopilotVSCode/releases/latest)
     y descomprímelo en una carpeta que vayas a conservar: el navegador la lee
     desde ahí.
  2. Abre `chrome://extensions` (`edge://extensions`) y activa el _Modo
     Desarrollador_.
  3. Pulsa _Cargar descomprimida_ y elige esa carpeta. Para pasar a una versión
     nueva, sustituye el contenido de la carpeta y recarga la extensión en esa
     misma página.

Sin Firefox Add-ons, cada release trae también el zip de Firefox:

- **Firefox (temporal, sin firma):** `about:debugging` → _Este Firefox_ →
  _Cargar complemento temporal_ → elige
  `m365-copilot-vscode-extension-firefox.zip` (no hace falta descomprimirlo).
  Firefox lo quita al cerrarse.
- **Firefox Developer Edition / Nightly / ESR:** pon
  `xpinstall.signatures.required` a `false` en `about:config` y luego
  `about:addons` → ⚙ → _Instalar complemento desde archivo_ con el `.zip`.

Firefox 140 o posterior. Si Firefox dice que el complemento «parece estar
dañado», el zip es de la 2.0.0 o anterior (no llevaba ID de complemento):
vuelve a descargarlo.

Después abre <https://m365.cloud.microsoft/chat/> y envía un mensaje.

## Cerrar sesión de Microsoft

El botón **Cerrar sesión de Microsoft** del popup (confirma en el propio botón)
es lo que hace posible renovar de verdad: borra la sesión de Microsoft de este
navegador y te deja en la pantalla de inicio de sesión.

Por qué hace falta: el token de Copilot lo entrega la sesión de Microsoft
(cookies de `login.microsoftonline.com` más la caché de tokens de MSAL), así
que mientras esa sesión siga ahí, pedir otro token lo entrega en silencio sin
preguntar nada. El botón, por orden: pasa por los endpoints de cierre de sesión
de Microsoft (Entra ID, cuenta personal y Office) **antes** de borrar nada
—necesitan las cookies para saber qué sesión cerrar—, cierra las pestañas de
Microsoft, borra todas las cookies de los dominios de Microsoft en todos los
contenedores (incluidas las particionadas) y vacía localStorage, IndexedDB,
Cache Storage, service workers y FileSystem de cada web de Microsoft.

La extensión de VS Code puede pedir lo mismo con su comando **Cerrar sesión y
volver a entrar**: abre esta web con un identificador en la URL, y la extensión
sólo obedece si coincide con el que VS Code tiene pendiente en su servidor
local, porque una URL la puede enlazar cualquier web. Si el navegador estaba
cerrado, la petición se recoge en el siguiente latido (hasta un minuto).

### Permisos

| Permiso                                                           | Para qué                                                                                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                                                         | El token capturado y el estado del auto-renovador.                                                                                    |
| `tabs`                                                            | Encontrar, recargar o abrir la pestaña de M365 Copilot.                                                                               |
| `alarms`                                                          | El latido de 1 min del auto-renovador (en MV3 el background se duerme).                                                               |
| `cookies`                                                         | Borrar las cookies de sesión de Microsoft al cerrar sesión.                                                                           |
| `browsingData`                                                    | Vaciar la caché de MSAL y el almacenamiento de las webs de Microsoft.                                                                 |
| `http://localhost/*`                                              | Enviar el token al servidor local de la extensión de VS Code.                                                                         |
| `*://*.microsoftonline.com/*` y el resto de dominios de Microsoft | Las dos APIs anteriores exigen permiso sobre cada cookie y cada origen que tocan. La lista la define `signOut.ts` en `packages/core`. |

`cookies`, `browsingData` y los dominios de Microsoft son **nuevos**: al
actualizar, el navegador los vuelve a pedir y la extensión queda desactivada
hasta que los aceptes.

## Desarrollo

```bash
pnpm install            # desde la raíz del repositorio
pnpm dev                # Chrome con HMR
pnpm dev:edge           # Edge con HMR
pnpm dev:firefox
pnpm build              # → ../../releases/chrome
pnpm build:edge         # → ../../releases/edge
pnpm build:firefox      # → ../../releases/firefox
pnpm zip && pnpm zip:edge && pnpm zip:firefox
pnpm typecheck
pnpm test               # política y ciclo de renovación contra un `chrome` falso
```

La publicación en Firefox Add-ons la hace
[`release.yml`](../../.github/workflows/release.yml) con cada tag `vX.Y.Z`
(`wxt submit`; los secrets que necesita están listados en el workflow). Los zips
de Chrome y Edge sólo se publican en la release de GitHub. A mano:
`pnpm exec wxt submit init` una vez (escribe `.env.submit`, ignorado por git) y
luego `pnpm exec wxt submit --firefox-zip … --firefox-sources-zip …`.

Stack: [WXT](https://wxt.dev/) + React 18 + TypeScript. El contrato compartido
con VS Code (puerto, rutas, tipos del perfil, utilidades de JWT) vive en
[`@m365copilot/core`](../../packages/core).

```
entrypoints/
  background.ts            service worker: almacenamiento, sincronización con VS Code, renovación
  content.ts               puente (mundo ISOLATED) entre la página y el background
  interceptor.content.ts   captura en el mundo MAIN (WebSocket / fetch / XHR / caché MSAL)
  popup/                   popup en React
utils/
  i18n.ts                  textos del popup y de los errores (en / es)
  refreshPolicy.ts         decisión de renovación, pura (con tests)
  tokenRefresher.ts        ciclo de renovación sobre chrome.alarms (con tests)
public/
  _locales/{en,es}/        nombre, descripción y tooltip de la extensión
```

**Traducciones:** los textos de la interfaz están en [`utils/i18n.ts`](utils/i18n.ts)
(el catálogo en español está tipado contra las claves en inglés); el nombre, la
descripción y el tooltip del manifiesto, en `public/_locales/<idioma>/messages.json`.
