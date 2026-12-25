/**
 * Cliente del receptor local de tokens (la extensión de VS Code).
 *
 * El servidor puede escuchar en varios puertos a la vez
 * (`m365copilot.tokenServer.ports` allí, `settings.receiver.ports` aquí): las
 * peticiones se prueban en orden hasta que uno responda. Que un puerto no
 * responda (VS Code cerrado, puerto movido) no es un error: se pasa al
 * siguiente.
 *
 * Puro salvo por `fetch`: los tests pueden instalar un `fetch` falso.
 */
import { TOKEN_SERVER_HOST } from "@m365copilot/core";

/** URLs base del receptor, en el orden en que hay que probarlas. */
export function receiverBaseUrls(ports: readonly number[]): string[] {
  return ports.map((port) => `http://${TOKEN_SERVER_HOST}:${port}`);
}

/**
 * Lanza `init` contra `path` en cada puerto hasta obtener CUALQUIER respuesta
 * HTTP (un 400 también es respuesta del servidor: el token fue rechazado y
 * reintentar en otro puerto sólo duplicaría el intento). Devuelve `null` sólo
 * si ningún puerto respondió (todos dieron error de red).
 */
export async function fetchReceiver(
  ports: readonly number[],
  path: string,
  init?: RequestInit,
): Promise<Response | null> {
  for (const base of receiverBaseUrls(ports)) {
    try {
      return await fetch(base + path, init);
    } catch {
      // Puerto caído: se prueba el siguiente.
    }
  }
  return null;
}

/**
 * Fan-out para escrituras: envía el POST a TODOS los puertos configurados, no
 * sólo al primero que responda. Así VS Code (51827) y un segundo backend
 * (p. ej. m365-copilot-server en 51829) reciben el mismo token de la extensión.
 *
 * Devuelve la primera respuesta 2xx; si ninguna dio 2xx pero alguna respondió,
 * devuelve esa respuesta (el llamador informa del HTTP de error); si ningún
 * puerto respondió, `null`.
 */
export async function postToAllReceivers(
  ports: readonly number[],
  path: string,
  init?: RequestInit,
): Promise<Response | null> {
  let firstResponse: Response | null = null;
  await Promise.all(
    receiverBaseUrls(ports).map(async (base) => {
      try {
        const res = await fetch(base + path, init);
        if (firstResponse === null || (res.ok && !firstResponse.ok)) firstResponse = res;
      } catch {
        // Puerto caído: los demás siguen recibiendo el push.
      }
    }),
  );
  return firstResponse;
}

import {pairedExchange,pairedHttpTransport,type PeerPair,type PairOperation,type PeerTransport} from "@m365copilot/core";

/**
 * Serialize a reset behind any in-process push and fence new pushes as soon
 * as reset is admitted. This cannot certify a lost remote ACK or survive a
 * worker restart: persistent cross-process revocation remains separately held.
 */
export class CredentialDeliveryFence {
  private active: Promise<boolean> | undefined;
  private resetting = false;
  private readonly captures = new Set<Promise<void>>();

  async capture(operation: () => Promise<void>): Promise<void> {
    if (this.resetting) return;
    const capture = Promise.resolve().then(operation);
    this.captures.add(capture);
    try { await capture; } finally { this.captures.delete(capture); }
  }

  send(operation: () => Promise<boolean>): Promise<boolean> {
    if (this.resetting || this.active) return Promise.resolve(false);
    const active = Promise.resolve().then(operation).finally(() => {
      if (this.active === active) this.active = undefined;
    });
    this.active = active;
    return active;
  }

  async reset<T>(operation: () => Promise<T>): Promise<T> {
    if (this.resetting) throw new Error("Credential reset already in progress");
    this.resetting = true;
    try {
      await Promise.allSettled([...this.captures, ...(this.active ? [this.active] : [])]);
      return await operation();
    } finally {
      this.resetting = false;
    }
  }
}

export interface PairedReceiverEndpoint {readonly port:number;readonly pair:PeerPair}
export type PairDeliveryStatus="confirmed"|"rejected"|"unknown";
export interface PairDeliveryReceipt {readonly port:number;readonly status:PairDeliveryStatus}
type Exchange=(pair:PeerPair,op:PairOperation,body:string,transport:PeerTransport)=>Promise<string>;

/** Explicit pairs only. Never use discovery or another peer's acknowledgement. */
export async function postPairedReceivers(
  peers:readonly PairedReceiverEndpoint[],op:"push"|"signout",body:string,
  exchange:Exchange=pairedExchange,
):Promise<PairDeliveryReceipt[]>{
  if(!Array.isArray(peers)||peers.length>16)throw new Error("Invalid paired receivers");
  const ports=new Set<number>();
  const keys=new Set<string>();
  for(const endpoint of peers){
    if(!endpoint||!endpoint.pair||endpoint.pair.localRole!=="browser"||
       !["server","vscode"].includes(endpoint.pair.remoteRole)||
       !Number.isInteger(endpoint.port)||endpoint.port<1||endpoint.port>65535||
       ports.has(endpoint.port)||keys.has(endpoint.pair.keyHex))
      throw new Error("Invalid or duplicate explicit receiver pair");
    ports.add(endpoint.port);keys.add(endpoint.pair.keyHex);
  }
  return Promise.all(peers.map(async ({port,pair}):Promise<PairDeliveryReceipt>=>{
    try{
      const response=JSON.parse(await exchange(pair,op,body,pairedHttpTransport(port)));
      return {port,status:response?.status===200&&response?.body?.success===true?"confirmed":"rejected"};
    }catch(error){
      return {port,status:error instanceof Error&&/confirmation missing/i.test(error.message)?"unknown":"rejected"};
    }
  }));
}
