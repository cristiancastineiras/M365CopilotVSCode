/** Local receiver configuration remains independent of Server/IDE
 * inference settings. Preserve every valid owner-configured port. */
import {TOKEN_SERVER_PORTS,MAX_TOKEN_SERVER_PORTS} from "@m365copilot/core";
import {LOCAL_SERVER_RECEIVER_PORT,validLocalReceiverPort} from "./receiver";
export interface ExtensionSettings {receiver:{ports:number[]}}
const defaults=[...new Set([LOCAL_SERVER_RECEIVER_PORT,...TOKEN_SERVER_PORTS,51829])];
export const DEFAULT_EXTENSION_SETTINGS:ExtensionSettings={receiver:{ports:defaults}};
export function sanitizeExtensionSettings(raw:unknown):ExtensionSettings {
  const record=raw&&typeof raw==="object"&&!Array.isArray(raw)?raw as Record<string,unknown>:{};
  const receiver=record.receiver;
  if(!receiver||typeof receiver!=="object"||Array.isArray(receiver)||!Object.hasOwn(receiver,"ports"))
    return {receiver:{ports:[...defaults]}};
  const ports=(receiver as {ports:unknown}).ports;
  if(!Array.isArray(ports))return {receiver:{ports:[...defaults]}};
  const clean=[...new Set(ports.map(p=>typeof p==="string"&&/^\d+$/.test(p)?Number(p):p).filter(validLocalReceiverPort))].slice(0,MAX_TOKEN_SERVER_PORTS);
  return {receiver:{ports:ports.length===0?[]:clean.length?clean:[...defaults]}};
}
/** Credential writes must not broaden a malformed or unavailable configuration. */
export function strictExtensionSettings(raw:unknown):ExtensionSettings {
  if(raw===undefined)return sanitizeExtensionSettings(undefined);
  if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("Invalid receiver configuration");
  const record=raw as Record<string,unknown>;
  // Older settings legitimately had no receiver field.
  if(!Object.hasOwn(record,"receiver"))return sanitizeExtensionSettings(undefined);
  const receiver=record.receiver;
  if(!receiver||typeof receiver!=="object"||Array.isArray(receiver))throw new Error("Invalid receiver configuration");
  const ports=(receiver as {ports?:unknown}).ports;
  if(!Array.isArray(ports)||ports.length>MAX_TOKEN_SERVER_PORTS||!ports.every(p=>validLocalReceiverPort(typeof p==="string"&&/^\d+$/.test(p)?Number(p):p)))
    throw new Error("Invalid receiver ports");
  return sanitizeExtensionSettings(raw);
}
