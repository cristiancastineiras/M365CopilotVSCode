/** Local token receiver clients. The actual companion credential path
 * addresses one explicit loopback receiver and never follows discovery
 * metadata, redirects or alternative ports. */
import {TOKEN_SERVER_HOST,TOKEN_SERVER_PORT} from "@m365copilot/core";

/** Historical helpers retained for callers/tests; not used by companion writes. */
export function receiverBaseUrls(ports:readonly number[]):string[]{
  return ports.map(port=>`http://${TOKEN_SERVER_HOST}:${port}`);
}
export async function fetchReceiver(ports:readonly number[],path:string,init?:RequestInit):Promise<Response|null>{
  for(const base of receiverBaseUrls(ports)){
    try{return await fetch(base+path,init);}catch{/* try next legacy port */}
  }
  return null;
}
export async function postToAllReceivers(ports:readonly number[],path:string,init?:RequestInit):Promise<Response|null>{
  let firstResponse:Response|null=null;
  await Promise.all(receiverBaseUrls(ports).map(async base=>{
    try{const res=await fetch(base+path,init);if(firstResponse===null||(res.ok&&!firstResponse.ok))firstResponse=res;}
    catch{/* legacy listener unavailable */}
  }));
  return firstResponse;
}

export function validLocalReceiverPort(value:unknown):value is number {
  return typeof value==="number"&&Number.isInteger(value)&&value>=1024&&value<=65535;
}
const buildPort=Number(import.meta.env?.VITE_M365_LOCAL_RECEIVER_PORT);
export const LOCAL_SERVER_RECEIVER_PORT=validLocalReceiverPort(buildPort)?buildPort:TOKEN_SERVER_PORT;
export const LOCAL_SERVER_RECEIVER_HOST=import.meta.env?.VITE_M365_LOCAL_RECEIVER_HOST==="127.0.0.1"?"127.0.0.1":TOKEN_SERVER_HOST;

export async function localServerRequest(
  ports:readonly number[],path:"/token"|"/signout"|"/health"|"/status",body?:string,
):Promise<Response|null>{
  if(!Array.isArray(ports)||ports.length!==1||!validLocalReceiverPort(ports[0]))return null;
  const port=ports[0];
  const writing=path==="/token"||path==="/signout";
  if(writing?typeof body!=="string":body!==undefined)return null;
  try{
    return await fetch(`http://${LOCAL_SERVER_RECEIVER_HOST}:${port}${path}`,{
      method:writing?"POST":"GET",
      ...(writing?{body,headers:{"Content-Type":"application/json"}}:{}),
      redirect:"error",credentials:"omit",signal:AbortSignal.timeout(10_000),
    });
  }catch{return null;}
}

/** Wait for in-process captures and delivery before resetting. Does not
 * certify cross-process remote ordering or lost acknowledgements. */
export class CredentialDeliveryFence {
  private active:Promise<boolean>|undefined;
  private resetting=false;
  private readonly captures=new Set<Promise<void>>();
  async capture(operation:()=>Promise<void>):Promise<void>{
    if(this.resetting)return;
    const capture=Promise.resolve().then(operation);
    this.captures.add(capture);
    try{await capture;}finally{this.captures.delete(capture);}
  }
  send(operation:()=>Promise<boolean>):Promise<boolean>{
    if(this.resetting||this.active)return Promise.resolve(false);
    const active=Promise.resolve().then(operation).finally(()=>{
      if(this.active===active)this.active=undefined;
    });
    this.active=active;
    return active;
  }
  async reset<T>(operation:()=>Promise<T>):Promise<T>{
    if(this.resetting)throw new Error("Credential reset already in progress");
    this.resetting=true;
    try{
      await Promise.allSettled([...this.captures,...(this.active?[this.active]:[])]);
      return await operation();
    }finally{this.resetting=false;}
  }
}
