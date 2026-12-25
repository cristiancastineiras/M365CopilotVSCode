/** Read-only evidence from the current local Server's authenticated menu.
 * Builtins, bundle candidates and custom presets are not observations. */
export interface ObservedModelGroup {
  lane:"included"|"paid";
  source:"getgptlist";
  scenario:string;
  status:"success"|"empty"|"failed"|"not_applicable";
  observedAt:number;
  selectors:string[];
}
const SELECTOR=/^[A-Za-z][A-Za-z0-9_.-]{0,95}(?:@paid)?$/;
const SCENARIO=/^[A-Za-z][A-Za-z0-9_.-]{0,95}$/;
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
export function observedModelGroups(raw:unknown):ObservedModelGroup[] {
  if(!record(raw))return [];
  const groups:ObservedModelGroup[]=[];
  for(const lane of ["included","paid"] as const){
    const value=raw[lane];
    if (!record(value)||value.source!=="getgptlist"||typeof value.scenario!=="string"||!SCENARIO.test(value.scenario)||
        typeof value.observedAt!=="number"||!Number.isFinite(value.observedAt)||value.observedAt<=0||
        !["success","empty","failed","not_applicable"].includes(String(value.status)))continue;
    const status=value.status as ObservedModelGroup["status"];
    if(status==="success"&&(!Array.isArray(value.selectors)||value.selectors.length>128||
      !value.selectors.every(v=>typeof v==="string"&&SELECTOR.test(v))))continue;
    const selectors=status==="success"?[...new Set(value.selectors as string[])]:[];
    groups.push({lane,source:"getgptlist",scenario:value.scenario,status:status==="success"&&selectors.length===0?"empty":status,
      observedAt:value.observedAt,selectors});
  }
  return groups;
}
export function lastObservedRequestTone(profile:unknown):string|null {
  if(!record(profile)||!record(profile.invocationTemplate))return null;
  const tone=profile.invocationTemplate.tone;
  return typeof tone==="string"&&SELECTOR.test(tone)?tone:null;
}
/** Avoid attributing the Server's prior account menu to a newer unsynced
 * browser capture. Server additionally fences menu evidence by account. */
export function currentObservedGroups(server:unknown, capturedAt:unknown):ObservedModelGroup[]{
  if(!record(server)||server.configured!==true||server.usable!==true||
      typeof capturedAt!=="string"||server.capturedAt!==capturedAt)return [];
  return observedModelGroups(server.modelDiscovery);
}
