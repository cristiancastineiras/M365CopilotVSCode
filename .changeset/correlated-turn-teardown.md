---
"@m365copilot/core": patch
"m365-copilot-vscode": patch
---

Correlate terminal events and stop acknowledgments with the active upstream request. Keep uncertain cancellation out of automatic retry and preserve authoritative response snapshots instead of duplicating streamed text.
