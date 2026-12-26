import assert from "node:assert/strict";
import { confirmedToolRelease, validateOfferedCall } from "../src/toolRelease.ts";

let sent = 0;
let confirm!: () => void;
const teardown = new Promise<void>(r => { confirm = r; });
const signal = new AbortController();
const pending = confirmedToolRelease(teardown, signal.signal, () => { sent++; });
await Promise.resolve();
assert.equal(sent, 0, "tool must not publish before upstream teardown");
confirm();
await pending;
assert.equal(sent, 1);
for (const bad of [undefined, Promise.reject(new Error("unconfirmed"))]) {
  await assert.rejects(() => confirmedToolRelease(bad, signal.signal, () => { sent++; }));
  assert.equal(sent, 1);
}
const cancelled = new AbortController();
cancelled.abort();
await assert.rejects(() => confirmedToolRelease(Promise.resolve(), cancelled.signal, () => { sent++; }));
assert.equal(sent, 1);
console.log("confirmed tool-release invariants passed");

const schema = {type:"object",required:["calls"],properties:{calls:{type:"array",items:{type:"object",required:["name","arguments"]}}}};
const offered = [{name:"nested",inputSchema:schema}];
assert.throws(() => validateOfferedCall({name:"nested",input:{calls:[{name:"x"}]}},offered));
assert.throws(() => validateOfferedCall({name:"not_offered",input:{}},offered));
assert.deepEqual(validateOfferedCall({name:"nested",input:{calls:[{name:"x",arguments:{}}]}},offered).input,{calls:[{name:"x",arguments:{}}]});

import {renderTranscript} from "../src/transcript.ts";
const history = renderTranscript([
  {role:"assistant",parts:[{kind:"toolCall",name:"read",input:"{}",callId:"first"},{kind:"toolCall",name:"read",input:"{}",callId:"second"}]},
  {role:"user",parts:[{kind:"toolResult",name:"read",text:"B",callId:"second",correlation:"matched"},{kind:"toolResult",name:"read",text:"A",callId:"first",correlation:"matched"}]},
]);
assert.match(history,/call_id="first"/);
assert.match(history,/call_id="second"/);
assert.match(history,/correlation=matched/);