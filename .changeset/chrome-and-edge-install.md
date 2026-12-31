---
"m365-copilot-vscode": patch
"m365-copilot-vscode-extension": patch
---

The browser extension is no longer in the Chrome Web Store. A copy installed from there no longer gets updates: remove it.

- On Chrome and Edge, use the Tampermonkey userscript, which does the same job and updates itself, or load the `.zip` of the release by hand.
- On Firefox nothing changes: it is still in Firefox Add-ons.
- The walkthrough and the guides explain each step, including the **Allow User Scripts** permission that Tampermonkey needs.
