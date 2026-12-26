import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import { DEFAULT_EXTENSION_SETTINGS,sanitizeExtensionSettings } from "../utils/settings.ts";
import { buildTokenPayload } from "../utils/syncPayload.ts";
import { currentObservedGroups,observedModelGroups,lastObservedRequestTone } from "../utils/detectedModels.ts";
import { advanceLocalCaptureCutoff,readCaptureCutoff,isFreshCapture,clearCurrentProfileVerified,readCredentialSyncState,readCredentialSettings,patchStorage } from "../utils/storage.ts";
import type {CopilotProfile} from "@m365copilot/core";

for(const raw of [undefined,null,42,"es",[],{}])assert.deepEqual(sanitizeExtensionSettings(raw),DEFAULT_EXTENSION_SETTINGS);
const old={language:"es",editor:{model:"Claude_Opus"},chat:{maxDurationMinutes:99},
  models:{custom:["Legacy"]},debug:{deep:true},notifications:{tokenExpiry:false},receiver:{ports:[51827,51829]}};
assert.deepEqual(sanitizeExtensionSettings(old),{receiver:{ports:[51827,51829]}});
assert.deepEqual(sanitizeExtensionSettings({receiver:{ports:[51829,"51827",51829]}}),{receiver:{ports:[51829,51827]}});
assert.deepEqual(sanitizeExtensionSettings({receiver:{ports:[51829]}}),{receiver:{ports:[51829]}});
assert.deepEqual(sanitizeExtensionSettings({receiver:{ports:[51827]}}),{receiver:{ports:[51827]}});
assert.deepEqual(sanitizeExtensionSettings({receiver:{ports:[]}}),{receiver:{ports:[]}});
assert.deepEqual(sanitizeExtensionSettings({receiver:{ports:[80,70000,"invalid"]}}),DEFAULT_EXTENSION_SETTINGS);
assert.equal(sanitizeExtensionSettings({receiver:{ports:Array.from({length:12},(_,i)=>20000+i)}}).receiver.ports.length,8);
console.log("preserved multiple configured receiver ports and no inference settings");

const profile:CopilotProfile={version:1,accessToken:"synthetic",endpoint:null,origin:"https://m365.cloud.microsoft",
  userAgent:"test",invocationTemplate:{tone:"Claude_Opus"},invocationType:4,claims:null,capturedAt:"2026-01-01T00:00:00.000Z"};
const stale={...profile,settings:old,editor:{model:"Wrong"},language:"es"};
const payload=buildTokenPayload(stale);
assert.deepEqual(payload,profile);
for(const key of ["settings","editor","language","models","chat","debug"])assert.equal(Object.hasOwn(payload,key),false);
assert.deepEqual(lastObservedRequestTone(profile),"Claude_Opus");
assert.equal(lastObservedRequestTone({invocationTemplate:{tone:"invalid value"}}),null);
console.log("raw normalized credential payload cannot transmit browser model/default/language/timeout overrides");

const observation={source:"getgptlist",scenario:"OfficeWebIncludedCopilot",status:"success",observedAt:123,
  selectors:["Gpt_62_Chat","Claude_Opus","Claude_Opus"]};
const groups=observedModelGroups({included:observation,paid:{...observation,scenario:"OfficeWebCopilot",status:"failed",
  selectors:["Unverified"]},bundleCandidates:["StaticOnly"]});
assert.deepEqual(groups.map(g=>g.selectors),[["Gpt_62_Chat","Claude_Opus"],[]]);
assert.equal(observedModelGroups({included:{...observation,source:"builtin"}}).length,0);
assert.equal(observedModelGroups({included:{...observation,selectors:["invalid model"]}}).length,0);
assert.equal(observedModelGroups({included:{...observation,status:"empty",selectors:["NotObserved"]}})[0]?.selectors.length,0);
assert.equal(currentObservedGroups({configured:true,usable:true,capturedAt:profile.capturedAt,modelDiscovery:{included:observation}},profile.capturedAt).length,1);
assert.equal(currentObservedGroups({configured:true,usable:true,capturedAt:"different account",modelDiscovery:{included:observation}},profile.capturedAt).length,0);
assert.equal(currentObservedGroups({configured:true,usable:false,capturedAt:profile.capturedAt,modelDiscovery:{included:observation}},profile.capturedAt).length,0);
const menuEvidence={...observation,selectors:["Claude_Opus","Chat"],menus:[
  {index:0,selectors:["Magic","Claude_Opus"]},{index:5,selectors:["Magic","Chat"]},{index:6,selectors:["Magic","Chat"]}]};
assert.deepEqual(observedModelGroups({included:menuEvidence})[0]?.menus,menuEvidence.menus);
const namedEvidence={...menuEvidence,menus:menuEvidence.menus.map((entry,i)=>({...entry,experienceName:["Researcher","bizchat-as-gpt-scenario","cwc-as-gpt-scenario"][i]}))};
assert.deepEqual(observedModelGroups({included:namedEvidence})[0]?.menus,namedEvidence.menus);
for(const experienceName of ["https://bad.invalid","Bad\nName","a".repeat(121),{}])assert.deepEqual(observedModelGroups({included:{...menuEvidence,menus:menuEvidence.menus.map(entry=>({...entry,experienceName}))}})[0]?.menus,menuEvidence.menus);
assert.equal(observedModelGroups({included:{...observation,selectors:[],menus:[{index:0,selectors:["Magic"]}]}})[0]?.status,"success");
assert.equal(observedModelGroups({included:{...menuEvidence,menus:[{index:0,selectors:["Magic"]},{index:0,selectors:["Chat"]}]}}).length,0);
assert.equal(observedModelGroups({included:{...menuEvidence,menus:[{index:64,selectors:["Magic"]}]}}).length,0);
assert.equal(observedModelGroups({included:{...menuEvidence,menus:[{index:0,selectors:["Magic","bad selector"]}]}}).length,0);
assert.equal(currentObservedGroups({configured:true,usable:true,capturedAt:"different account",modelDiscovery:{included:menuEvidence}},profile.capturedAt).length,0);
console.log("only current successful observed account menu selectors; unknown/failed and requested tone distinct");

const globals=globalThis as unknown as {chrome?:unknown};
const originalChrome=globals.chrome;
let values:Record<string,unknown>={currentProfile:profile};
let failRead=false;
globals.chrome={runtime:{id:"synthetic"},storage:{local:{
  get:async(keys:string|string[])=>{
    if(failRead){failRead=false;throw new Error("synthetic read failure");}
    return Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(values,k)).map(k=>[k,values[k]]));
  },
  set:async(next:Record<string,unknown>)=>{values={...values,...next};},
}}};
try {
  const fingerprint="a".repeat(64);
  values.syncState={uncertainTokenFingerprints:[fingerprint]};
  failRead=true;
  await assert.rejects(patchStorage("syncState",{lastError:"transient"}));
  assert.deepEqual((await readCredentialSyncState()).uncertainTokenFingerprints,[fingerprint]);
  await patchStorage("syncState",{lastError:"later"});
  assert.deepEqual((await readCredentialSyncState()).uncertainTokenFingerprints,[fingerprint]);
  values.syncState={uncertainTokenFingerprints:"invalid"};
  await assert.rejects(patchStorage("syncState",{lastError:"bad"}));
  values.settings={receiver:{ports:[51829]}};
  failRead=true;
  await assert.rejects(readCredentialSettings());
  assert.deepEqual((await readCredentialSettings()).receiver.ports,[51829]);
  values.settings={receiver:{ports:["bad"]}};
  await assert.rejects(readCredentialSettings());
  delete values.settings;
  assert.deepEqual(await readCredentialSettings(),DEFAULT_EXTENSION_SETTINGS);
  assert.equal(await readCaptureCutoff(),0);
  const resetAt=Date.now()-5000;
  assert.equal(await advanceLocalCaptureCutoff(resetAt),resetAt);
  assert.equal(await advanceLocalCaptureCutoff(resetAt-1),resetAt);
  assert.equal(isFreshCapture(new Date(resetAt-1).toISOString(),await readCaptureCutoff()),false);
  assert.equal(isFreshCapture(new Date(resetAt).toISOString(),await readCaptureCutoff()),false);
  assert.equal(isFreshCapture(new Date(resetAt+1).toISOString(),await readCaptureCutoff()),true);
  assert.equal(isFreshCapture(new Date(Date.now()+5000).toISOString(),await readCaptureCutoff()),false);
  assert.equal(isFreshCapture(undefined,await readCaptureCutoff()),false);
  await clearCurrentProfileVerified();
  assert.equal(values.currentProfile,null);
  delete values.secureCaptureCutoff;
  await assert.rejects(readCaptureCutoff(),/freshness state unavailable/);
}finally{globals.chrome=originalChrome;}
console.log("persistent local capture cutoff and verified reset clearing passed");

// The view-level JSX contract: no technical account or model panel in the
// main view, and the read-only details follow both Settings action buttons.
const app=readFileSync(new URL("../entrypoints/popup/App.tsx",import.meta.url),"utf8");
const panel=readFileSync(new URL("../entrypoints/popup/components/SettingsPanel.tsx",import.meta.url),"utf8");
assert.equal(app.includes('t("row.account")'),false);
assert.equal(app.includes('t("detected.title")'),false);
const back=panel.indexOf('t("settings.close")');
const account=panel.indexOf('t("row.account")');
const detected=panel.indexOf('t("detected.title")');
assert.ok(panel.indexOf('t(saved?"settings.saved":"settings.save")')<back);
assert.ok(back>=0&&account>back&&detected>account);
assert.ok(app.includes('profile.server?.capturedAt===profile.capturedAt&&profile.server?.usable'));
assert.ok(panel.includes('detected.unknown')&&panel.includes('detected.readOnly'));
console.log("read-only account and model details appear after Settings actions, not in main view");