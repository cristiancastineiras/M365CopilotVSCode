---
"m365-copilot-vscode": patch
"@m365copilot/core": patch
"@m365copilot/tui": patch
---

Answers no longer come out twice (#63, #53).

Since mid-December the service empties a message and sends it again, and at the end it sends a cleaned-up copy of the whole text. The extension took each copy for new text: answers came out two or three times, and the tool calls of the agent were reported as cut off and did not run. It now follows each message as it changes and only adds what is new. Thanks to @jvalenzuelasanz, who found the conflicting copies (#65).
