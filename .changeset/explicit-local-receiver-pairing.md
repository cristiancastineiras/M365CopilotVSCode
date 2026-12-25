---
"@m365copilot/core": major
"m365-copilot-vscode": major
"m365-copilot-vscode-extension": major
---

Require explicit local peer pairing for credential delivery instead of trusting a health response. Persist ordered browser-to-server credential delivery and sign-out state; reject stale captures, historical receipts, and ambiguous outcomes without replay.

Migration required: configure a matching owner-local peer before credential delivery. Unpaired or legacy credential delivery and unverified reverse routes are held rather than silently falling back. The separate browser inference fallback is not activated.
