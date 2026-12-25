---
"m365-copilot-vscode-extension": patch
---

Keep the browser companion focused on credential capture and refresh. Display only current account model observations from the configured local receiver (or explicitly report availability unknown), and remove the browser model, language, timeout and custom model controls. Inference choices remain with the Server and VS Code. Migrate historical receiver lists to a single explicit loopback endpoint with no discovery-based credential forwarding, and preserve browser-local capture/reset ordering.
