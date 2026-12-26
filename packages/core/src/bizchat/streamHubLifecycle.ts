/**
 * OFFLINE normalized StreamHub lifecycle contract, not a wire decoder,
 * transport adapter or entitlement implementation. Native correlation and
 * stop semantics still require authorized provider acceptance.
 */
type TerminalOutcome = "completed" | "license_refusal" | "stopped" | "error";
export type StreamHubLifecycleEvent = {requestId:string} & (
  | {type:"cursor_reset";cursor:string}
  | {type:"text_delta";cursor:string;text:string}
  | {type:"answer_complete"}
  | {type:"request_end";outcome:TerminalOutcome}
  | {type:"socket_closed"}
);
export class StreamHubLifecycle {
  private readonly requestId:string;
  private cursor:string|null=null;
  private readonly retired=new Set<string>();
  private output="";
  private terminal:TerminalOutcome|null=null;
  private answered=false;
  private stopRequested=false;
  constructor(requestId:string){
    if(!requestId)throw new Error("A current request identity is required.");
    this.requestId=requestId;
  }
  get text():string{return this.output;}
  get outcome():TerminalOutcome|null{return this.terminal;}
  get answerComplete():boolean{return this.answered;}
  get canRelease():boolean{return this.terminal!==null;}
  get awaitingStop():boolean{return this.stopRequested&&!this.canRelease;}
  requestStop():void{this.stopRequested=true;}
  accept(event:StreamHubLifecycleEvent):void{
    if(event.requestId!==this.requestId||this.terminal!==null)return;
    switch(event.type){
      case "cursor_reset":
        if(!event.cursor||event.cursor===this.cursor||this.retired.has(event.cursor))return;
        if(this.cursor!==null)this.retired.add(this.cursor);
        this.cursor=event.cursor;this.output="";this.answered=false;return;
      case "text_delta":
        if(this.cursor!==null&&event.cursor===this.cursor&&!this.answered)this.output+=event.text;
        return;
      case "answer_complete":
        this.answered=true;return;
      case "request_end":
        if(["completed","license_refusal","stopped","error"].includes(event.outcome))this.terminal=event.outcome;
        return;
      case "socket_closed":
        // A local close is not a correlated provider terminal event.
        return;
    }
  }
}
