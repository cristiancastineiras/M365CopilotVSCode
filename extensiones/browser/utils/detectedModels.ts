/** Read-only evidence from the current local Server's authenticated menu.
 * Builtins, bundle candidates and custom presets are not observations. */
export interface ObservedModelGroup {
  lane:"included"|"paid";
  source:"getgptlist";
  scenario:string;
  status:"success"|"empty"|"failed"|"not_applicable";
  observedAt:number;
  selectors:string[];
  /** Original menu indexes; absent only for legacy observations. */
  menus?: {index:number;selectors:string[];experienceName?:string}[];
}
const SELECTOR=/^[A-Za-z][A-Za-z0-9_.-]{0,95}(?:@paid)?$/;
const RAW_SELECTOR=/^[A-Za-z][A-Za-z0-9_.-]{1,63}$/;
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
    let menus:ObservedModelGroup["menus"];
    if(Object.hasOwn(value,"menus")){
      if((status!=="success"&&status!=="empty")||!Array.isArray(value.menus)||!value.menus.length||value.menus.length>64)continue;
      const indexes=new Set<number>();
      const found:NonNullable<ObservedModelGroup["menus"]>=[];
      let valid=true,total=0;
      for(const menu of value.menus){
        if(!record(menu)||typeof menu.index!=="number"||!Number.isSafeInteger(menu.index)||menu.index<0||menu.index>=64||indexes.has(menu.index)||
            !Array.isArray(menu.selectors)||menu.selectors.length>128||!menu.selectors.every(id=>typeof id==="string"&&RAW_SELECTOR.test(id))){
          valid=false;break;
        }
        indexes.add(menu.index);total+=menu.selectors.length;
        const rawName=menu.experienceName;
        const experienceName=typeof rawName==="string"&&rawName.trim()===rawName&&/^[A-Za-z0-9][A-Za-z0-9_. -]{0,119}$/.test(rawName)?rawName:undefined;
        found.push({index:menu.index,selectors:[...new Set(menu.selectors as string[])],...(experienceName?{experienceName}:{})});
      }
      if(!valid||total>2048||found.some(menu=>menu.selectors.length>0)!==(status==="success"))continue;
      const ids=new Set(found.flatMap(menu=>menu.selectors).filter(id=>!/^magic$/i.test(id)));
      if(selectors.some(id=>!ids.has(id)))continue;
      menus=found;
    }
    groups.push({lane,source:"getgptlist",scenario:value.scenario,status:status==="success"&&selectors.length===0&&!menus?"empty":status,
      observedAt:value.observedAt,selectors,...(menus?{menus}:{})});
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
