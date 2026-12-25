---
"m365-copilot-vscode": patch
"m365-copilot-vscode-extension": patch
"@m365copilot/tui": patch
---

The token now reaches VS Code when port 51827 cannot be opened.

On Windows, Hyper-V, WSL2 and Docker reserve random port ranges on every boot. When 51827 landed in one, the local server failed with `listen EACCES: permission denied 127.0.0.1:51827` and the browser extension kept saying "VS Code is not answering", with nothing to configure.

- The local server (VS Code and the TUI) now tries `51827`, then `41827`, then `31827`, and the log says which port it is using and why the others were skipped.
- The browser extension and the userscript ask `/health` on the three ports and send the token to the one that answers as M365 Copilot. A port taken by another program never receives the token.
- A second window or a TUI still leaves the receiver to whoever already has it, instead of opening another port.

Update the browser extension (or the userscript) together with the VS Code extension: an older one only looks at 51827.
