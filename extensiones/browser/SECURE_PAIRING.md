# Explicit local M365 Server credential pairing (v2)

This is the Browser → local M365 Server **credential refresh** route only. It does not enable browser inference fallback, userscript delivery, VS Code credential delivery or remote sign-out commands.

## Provision

1. Prepare a fresh matching server peer using owner-authorized secret storage; revoke the previous server peer before replacing it. Use a cryptographically random 256-bit key and fresh browser/server IDs. Never reuse an old pairing key.
2. Put the matching browser endpoint in a short-lived, owner-only local JSON file (max 8 KiB). The exact schema is:

   `{"port":51829,"pair":{"localId":"<fresh-browser-id>","remoteId":"<fresh-server-id>","localRole":"browser","remoteRole":"server","keyHex":"<64 lowercase hex digits>"}}`

   The placeholders are deliberately invalid. The server reverses local/remote IDs and roles. Do not send the file to a chat, public endpoint, or source repository.
3. In the installed extension popup **Settings → Secure local M365 Server pairing**, select that file using the native picker, confirm the fresh matching pair and revoked old pair, and select **Provision fresh server pair**. Provisioning never transmits a profile. The normal token refresher or an explicit sync subsequently authenticates the peer before transferring encrypted data.
4. Remove the temporary file after successful import and verify the receiver's authenticated status. The extension stores the pair in Chrome/Edge trusted extension-context local storage, not ordinary transmitted settings; it holds the route if trusted-context access is unavailable.

## Recovery and safety

- One active local Server pair is supported. Legacy unsequenced peers are not used; VS Code and browser inference fallback remain held. The active pair's monotonic highwater and complete at-most-once journal are durable across service-worker restarts, local sign-out, and hard reset.
- A new sequence and its receipt reservation are persisted and read back before transport. The encrypted payload has shape `{version:2,sequence:<positive safe integer>,payload:<existing JSON string>}`. The server independently persists its monotonic receiving highwater. Same-token retries do not create fresh requests. An unknown delivery is never replayed; a later fresh token can use a new sequence only if no unresolved sign-out is present.
- A sign-out intent is persisted before local profile clearing. Pending, rejected, or unknown sign-out receipts fence all subsequent pushes. A confirmed sign-out does not revive pre-sign-out tokens. The local capture freshness cutoff is persisted before reset and advanced after reset before remote sign-out is acknowledged; previously unseen captures timestamped before/during that reset are rejected, even after worker restart/re-pair. Capture time is only a freshness fence, not identity or login proof. An older successful receipt never certifies the current receiver after a later push or unknown outcome.
- If the counter or journal is missing, malformed, truncated, or cannot be written and verified, stop. Do not reset counters, modify storage by hand, or replay old requests. When the state is readable, explicit fresh-key/ID provisioning replaces it only after the owner revokes the old server pair. If local state is corrupt or absent after storage loss, the owner must revoke the old server peer and establish a new pair; a clean local extension storage initialization may be needed after preserving diagnostic state. Never re-import the old pairing file.
- Journal storage is bounded to 8,192 operations and 256 retired key digests. Reaching a bound requires controlled fresh pairing, not silent journal eviction.

Keys reside only in owner-administered server secret storage and trusted local extension storage. They are not written into health responses, logs, the UI, or transmitted settings. Browser or operating-system administrators with access to the extension profile remain within the local trust boundary.
