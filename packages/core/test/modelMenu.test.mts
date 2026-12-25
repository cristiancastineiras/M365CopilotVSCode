import assert from "node:assert/strict";
import {parseModelMenu,parseModelMenus,combineMenus} from "../src/bizchat/modelCatalog.ts";
const menu=(selectors:string[])=>({clientPreferences:{modelSelectorMetadata:{availableModelSelectionOptions:selectors.map(id=>({id}))}}});
const fixture={gptList:[menu(["Magic","Claude_Opus"]),{},{},{},{},menu(["Magic","Chat","Reasoning","Gpt_62_Chat","Gpt_62_Sol_Reasoning"]),menu(["Magic","Chat","Reasoning","Gpt_62_Chat","Gpt_62_Sol_Reasoning"])]};
assert.deepEqual(parseModelMenu(fixture)?.map(entry=>entry.tone),["Claude_Opus","Chat","Reasoning","Gpt_62_Chat","Gpt_62_Sol_Reasoning"]);
assert.deepEqual(parseModelMenu({gptList:[menu([]),menu(["Magic","Claude_Opus"])]})?.map(entry=>entry.tone),["Claude_Opus"]);
console.log("all returned menus contribute distinct normalized selector IDs");
const namedMenus={gptList:fixture.gptList.map((entry,index)=>({...entry,name:["Researcher","","","","","bizchat-as-gpt-scenario","cwc-as-gpt-scenario"][index]}))};
assert.deepEqual(parseModelMenus(namedMenus)?.menus.map(menu=>({index:menu.index,experienceName:(menu as {experienceName?:string}).experienceName})),[{index:0,experienceName:"Researcher"},{index:5,experienceName:"bizchat-as-gpt-scenario"},{index:6,experienceName:"cwc-as-gpt-scenario"}]);
assert.deepEqual(parseModelMenu(namedMenus),parseModelMenu(fixture));
for(const name of ["", "https://example.invalid", "a".repeat(121), "Bad\nName", {name:"Researcher"}])assert.deepEqual(parseModelMenus({gptList:[{...menu(["Magic"]),name}]})?.menus,[{index:0,selectors:["Magic"]}]);
const parsed=parseModelMenus(fixture)!;
assert.deepEqual(parsed.menus,[
  {index:0,selectors:["Magic","Claude_Opus"]},
  {index:5,selectors:["Magic","Chat","Reasoning","Gpt_62_Chat","Gpt_62_Sol_Reasoning"]},
  {index:6,selectors:["Magic","Chat","Reasoning","Gpt_62_Chat","Gpt_62_Sol_Reasoning"]},
]);
assert.deepEqual(parseModelMenus({gptList:[menu([]),menu(["Magic"])]}),{
  entries:[],menus:[{index:0,selectors:[]},{index:1,selectors:["Magic"]}],
});
const named=(id:string,name:string)=>({clientPreferences:{modelSelectorMetadata:{availableModelSelectionOptions:[{id,menuItemTitle:name}]}}});
const conflict=parseModelMenus({gptList:[named("Shared","Name A"),named("Shared","Name B"),named("Shared","Name B")]})!;
assert.deepEqual(conflict.entries,[{tone:"Shared"}]);
assert.deepEqual(combineMenus(conflict.entries,[{tone:"Shared",name:"Named paid"}]).map(e=>e.tone),["Shared"]);
assert.deepEqual(parseModelMenus({gptList:[menu([" Magic","Magic","Magic","Claude_Opus@paid","Bad ID","GPT_62_CHAT","GPT_62_CHAT"])]})?.menus,[{index:0,selectors:["Magic","GPT_62_CHAT"]}]);
assert.equal(parseModelMenus({gptList:Array(65).fill(menu(["Magic"]))}),null);
assert.equal(parseModelMenus({gptList:[menu(Array.from({length:129},(_,i)=>"Model_"+i))]}),null);
const nested:any={itemGroup:[]};let current=nested;
for(let i=0;i<10;i++){const node={itemGroup:[]};current.itemGroup.push(node);current=node;}
assert.equal(parseModelMenus({gptList:[{clientPreferences:{modelSelectorMetadata:{availableModelSelectionOptions:[nested]}}}]}),null);
console.log("menu provenance, Magic-only, conflict neutralization and malformed/oversized bounds passed");
