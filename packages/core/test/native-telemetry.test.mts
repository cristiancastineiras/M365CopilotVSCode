import assert from "node:assert/strict";
import { TurnSummary } from "../src/bizchat/client.ts";

const summary = new TurnSummary(1000);
summary.scenario = "OfficeWebPremiumConsumerCopilot";
summary.observe({throttling:{maxNumUserMessagesInConversation:600,numUserMessagesInConversation:4,numLongDocSummaryUserMessagesInConversation:0,metering:{
  DeepResearch:{remainingAllowance:100}, GPT62SolQueryDaily:{remainingAllowance:23}, GPT62SolQueryWeekly:{remainingAllowance:58},
  GPT62SolQueryDailyWord:{remainingAllowance:40}, GPT62SolQueryWeeklyWord:{remainingAllowance:75}, ArbitrarySecret:{remainingAllowance:1}
}},result:{value:"Success",serviceVersion:"1.0.03636.74237"},messages:[{author:"bot",contentOrigin:"officeweb"},{author:"bot",contentOrigin:"SECRET_ORIGIN"}]});
summary.noteText(10,1100);
summary.noteText(20,1300);
summary.noteText(5,2500);
const obs=summary.quotaObservation(12345);
assert.deepEqual(obs.modelAllowances,{DeepResearch:100,GPT62SolQueryDaily:23,GPT62SolQueryWeekly:58,GPT62SolQueryDailyWord:40,GPT62SolQueryWeeklyWord:75});
assert.equal(obs.accountDaily,null);
assert.deepEqual(obs.diagnostics,{scenario:"OfficeWebPremiumConsumerCopilot",origins:["officeweb"],serviceVersion:"1.0.03636.74237",conversation:{used:4,max:600,longDocSummaries:0},stream:{firstTextMs:100,textEvents:3,receivedChars:35,maxGapMs:1200,stallEvents:1}});
assert.ok(!JSON.stringify(obs).includes("SECRET"));
summary.observe({throttling:{metering:{GPT62SolQueryDailyWord:{remainingAllowance:-1}},numUserMessagesInConversation:-3,maxNumUserMessagesInConversation:600}});
const invalid=summary.quotaObservation(12346);
assert.equal(invalid.modelAllowances.GPT62SolQueryDailyWord,undefined);
assert.deepEqual(invalid.diagnostics?.conversation,{used:4,max:600,longDocSummaries:0});
summary.observe({throttling:{numUserMessagesInConversation:5}});
assert.deepEqual(summary.quotaObservation().diagnostics?.conversation,{used:4,max:600,longDocSummaries:0});
summary.scenario="OfficeWebPrivateProjectCopilot";
const unknown=summary.quotaObservation();
assert.equal(unknown.scenario,"unknown");
assert.equal(unknown.diagnostics?.scenario,"unknown");
assert.ok(!JSON.stringify(unknown).includes("PrivateProject"));
console.log("Native Copilot telemetry: PASS");
