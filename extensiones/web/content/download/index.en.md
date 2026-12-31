---
title: "Download M365 Copilot for VS Code"
heading: "Download the pack"
layout: download
description: "Install the M365 Copilot extension for VS Code and its browser piece: the Tampermonkey userscript on Chrome and Edge, or the extension from Firefox Add-ons."
---

## Installing the browser piece

You need one: the userscript or the browser extension. They do the same job.

### Chrome, Edge and other Chromium browsers

The browser extension is no longer in the Chrome Web Store. If you installed it from there, remove it: it no longer gets updates. There are two ways to replace it.

**The userscript (recommended).** It updates itself.

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. Let it run scripts: right-click its icon, choose **Manage extension** and turn on **Allow User Scripts**. If your browser does not have that switch, turn on **Developer mode** in `chrome://extensions` (or `edge://extensions`). Without this, the script installs but never runs.
3. [Install the userscript](https://raw.githubusercontent.com/cristiancastineiras/M365CopilotVSCode/main/extensiones/vscode/m365copilot-token.user.js): Tampermonkey opens and asks you to confirm.

**The extension's `.zip`.** You load it by hand, and it does not update itself.

1. Download `m365-copilot-vscode-extension-chrome.zip` (or `-edge.zip`) from the [latest release](https://github.com/cristiancastineiras/M365CopilotVSCode/releases/latest) and unzip it into a folder you will keep: the browser reads it from there.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose that folder. For a new version, replace the folder's content and reload the extension on that same page.

### Firefox

Install it from [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/microsoft-365-copilot-vs-code/). Firefox 140 or later. It updates itself: each new version arrives once the store has reviewed it.

### Without Firefox Add-ons

Every [release](https://github.com/cristiancastineiras/M365CopilotVSCode/releases/latest) also has the Firefox `.zip`:

- **Firefox, temporary:** `about:debugging` → **This Firefox** → **Load Temporary Add-on** and choose `m365-copilot-vscode-extension-firefox.zip` (no need to unzip it). Firefox removes it when it closes.
- **Firefox Developer Edition, Nightly or ESR:** set `xpinstall.signatures.required` to `false` in `about:config`, then `about:addons` → ⚙ → **Install Add-on From File** with the `.zip`.

## Installing the VS Code extension from a file

Open the Extensions view in VS Code, click the `…` menu and choose **Install from VSIX…**. Or from a terminal: `code --install-extension m365-copilot-vscode-X.Y.Z.vsix`.

## Then connect

Open [Microsoft 365 Copilot](https://m365.cloud.microsoft/chat/) and send a message. With the userscript, Tampermonkey asks the first time to let it connect to `localhost`: choose **Always allow**, that is VS Code. When the extension's popup or the userscript's panel says **Connected to VS Code**, you are ready to chat.
