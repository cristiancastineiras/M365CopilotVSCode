/** The companion keeps only local receiver configuration. Inference
 * language, model, timeout, and custom catalog belong to the Server/IDE. */
import { LOCAL_SERVER_RECEIVER_PORT,validLocalReceiverPort } from "./receiver";
export interface ExtensionSettings {
  receiver: { ports: number[] };
}
export const DEFAULT_EXTENSION_SETTINGS: ExtensionSettings={
  receiver:{ports:[LOCAL_SERVER_RECEIVER_PORT]},
};
export function sanitizeExtensionSettings(raw:unknown):ExtensionSettings {
  const record=raw&&typeof raw==="object"&&!Array.isArray(raw)?raw as Record<string,unknown>:{};
  const receiver=record.receiver;
  if (!receiver||typeof receiver!=="object"||Array.isArray(receiver)||
      !Object.hasOwn(receiver,"ports"))return {receiver:{ports:[LOCAL_SERVER_RECEIVER_PORT]}};
  const ports=(receiver as {ports:unknown}).ports;
  // Migrate historical fanout lists to one explicitly configured receiver.
  // A deployment default wins only when it was already in the legacy list.
  const valid=Array.isArray(ports)?ports.map(p=>typeof p==="string"&&/^\d+$/.test(p)?Number(p):p).filter(validLocalReceiverPort):[];
  const selected=valid.includes(LOCAL_SERVER_RECEIVER_PORT)?LOCAL_SERVER_RECEIVER_PORT:valid[0];
  return {receiver:{ports:selected===undefined?[]:[selected]}};
}
