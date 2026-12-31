---
title: "Descargar M365 Copilot for VS Code"
heading: "Descarga el pack"
slug: descarga
layout: download
description: "Instala la extensión M365 Copilot para VS Code y su pieza del navegador: el userscript de Tampermonkey en Chrome y Edge, o la extensión de Firefox Add-ons."
---

## Instalar la pieza del navegador

Necesitas una: el userscript o la extensión de navegador. Hacen lo mismo.

### Chrome, Edge y otros navegadores Chromium

La extensión de navegador ya no está en la Chrome Web Store. Si la instalaste desde ahí, quítala: ya no recibe actualizaciones. Hay dos formas de sustituirla.

**El userscript (recomendado).** Se actualiza solo.

1. Instala [Tampermonkey](https://www.tampermonkey.net/).
2. Déjale ejecutar scripts: clic derecho en su icono, elige **Gestionar extensión** y activa **Permitir secuencias de comandos del usuario**. Si tu navegador no tiene ese interruptor, activa el **Modo Desarrollador** en `chrome://extensions` (o `edge://extensions`). Sin esto, el script se instala pero nunca se ejecuta.
3. [Instala el userscript](https://raw.githubusercontent.com/cristiancastineiras/M365CopilotVSCode/main/extensiones/vscode/m365copilot-token.user.js): se abre Tampermonkey y te pide confirmarlo.

**El `.zip` de la extensión.** Se carga a mano y no se actualiza solo.

1. Descarga `m365-copilot-vscode-extension-chrome.zip` (o `-edge.zip`) de la [última release](https://github.com/cristiancastineiras/M365CopilotVSCode/releases/latest) y descomprímelo en una carpeta que vayas a conservar: el navegador la lee desde ahí.
2. Abre `chrome://extensions` (o `edge://extensions`) y activa el **Modo Desarrollador**.
3. Pulsa **Cargar descomprimida** y elige esa carpeta. Para pasar a una versión nueva, sustituye el contenido de la carpeta y recarga la extensión en esa misma página.

### Firefox

Instálala desde [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/microsoft-365-copilot-vs-code/). Firefox 140 o posterior. Se actualiza sola: cada versión nueva llega en cuanto la tienda termina de revisarla.

### Sin Firefox Add-ons

Cada [release](https://github.com/cristiancastineiras/M365CopilotVSCode/releases/latest) trae también el `.zip` de Firefox:

- **Firefox, temporal:** `about:debugging` → **Este Firefox** → **Cargar complemento temporal** y elige `m365-copilot-vscode-extension-firefox.zip` (no hace falta descomprimirlo). Firefox lo quita al cerrarse.
- **Developer Edition, Nightly o ESR:** pon `xpinstall.signatures.required` a `false` en `about:config`, y luego `about:addons` → ⚙ → **Instalar complemento desde archivo** con el `.zip`.

## Instalar la extensión de VS Code desde un archivo

Abre la vista de Extensiones de VS Code, pulsa el menú `…` y elige **Instalar desde VSIX…**. O desde una terminal: `code --install-extension m365-copilot-vscode-X.Y.Z.vsix`.

## Después, conecta

Abre [Microsoft 365 Copilot](https://m365.cloud.microsoft/chat/) y envía un mensaje. Con el userscript, la primera vez Tampermonkey pide permiso para conectarse a `localhost`: elige **Permitir siempre**, es VS Code. Cuando el popup de la extensión o el panel del userscript digan **Conectado con VS Code**, ya puedes chatear.
