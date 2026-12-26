import {validateToolInput,type DecodedToolCall,type OfferedTool} from "@m365copilot/core/bizchat";

export function validateOfferedCall(call: DecodedToolCall, offered: readonly OfferedTool[]): DecodedToolCall {
  const matches = offered.filter(tool => tool.name === call.name);
  if (matches.length !== 1) throw new Error("Tool call was not unambiguously offered.");
  const validated = validateToolInput(matches[0]!.inputSchema, call.input);
  if (!validated.ok) throw new Error("Tool call withheld: invalid arguments.");
  return {...call,input:validated.input};
}
/** A decoded tool is not executable until the provider confirms teardown. */
export async function confirmedToolRelease(
  teardown: Promise<void> | undefined,
  signal: AbortSignal,
  publish: () => void,
  timeoutMs = 15_000,
): Promise<void> {
  const error = () => new Error("Tool call withheld: provider teardown is unconfirmed or the request was cancelled. Do not replay.");
  if (!teardown || signal.aborted) throw error();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(error()), timeoutMs);
      abort = () => reject(error());
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    try { await Promise.race([teardown, guard]); }
    catch { throw error(); }
    if (signal.aborted) throw error();
    publish();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
  }
}
