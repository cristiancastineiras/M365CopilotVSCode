---
"m365-copilot-vscode": patch
"m365-copilot-vscode-extension": patch
---

Every dependency is up to date, with no known vulnerabilities. Of the ones that had any, only `ws`, the WebSocket library, travels inside the VS Code extension: a server could have used them to freeze it or crash it.

Every file of a release is now signed with its build provenance. To check that a download was built from this source: `gh attestation verify <file> --repo cristiancastineiras/M365CopilotVSCode`.
