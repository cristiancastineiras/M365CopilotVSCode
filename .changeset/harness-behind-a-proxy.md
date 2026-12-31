---
"m365-copilot-vscode": patch
---

The guide explains how to get past the `400 Bad Request` that the Copilot harness gives on networks whose proxy comes from a PAC script (#45). It is a VS Code bug, and a `NO_PROXY` environment variable works around it.
