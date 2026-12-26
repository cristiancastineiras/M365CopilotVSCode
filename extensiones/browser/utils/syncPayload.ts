/** Credential refresh uses the historical raw profile contract. Never
 * attach browser inference settings, including those saved by older builds. */
import type { CopilotProfile } from "@m365copilot/core";
export function buildTokenPayload(profile:CopilotProfile):CopilotProfile {
  return {version:profile.version,accessToken:profile.accessToken,
    endpoint:profile.endpoint,origin:profile.origin,userAgent:profile.userAgent,
    invocationTemplate:profile.invocationTemplate,invocationType:profile.invocationType,
    claims:profile.claims,capturedAt:profile.capturedAt};
}
