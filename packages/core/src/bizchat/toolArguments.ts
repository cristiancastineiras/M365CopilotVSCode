/** Bounded structural guard for client-offered tool calls.
 * The tool host remains the authority for full JSON Schema, permission, and
 * execution. Never evaluate input or invent missing values. */
import { isDeepStrictEqual } from "node:util";

type Dict = Record<string, unknown>;
const object = (v: unknown): Dict | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Dict : undefined;
const MAX_DEPTH = 12;
const MAX_NODES = 2048;
class InvalidShape extends Error {}

function expectedTypes(schema: Dict): string[] {
  if (typeof schema.type === "string") return [schema.type];
  if (Array.isArray(schema.type)) return schema.type.filter((x): x is string => typeof x === "string");
  if (object(schema.properties)) return ["object"];
  if (schema.items) return ["array"];
  return [];
}
function matches(v: unknown, t: string): boolean {
  switch(t) {
    case "object": return object(v) !== undefined;
    case "array": return Array.isArray(v);
    case "null": return v === null;
    case "integer": return typeof v === "number" && Number.isInteger(v);
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "string": case "boolean": return typeof v === t;
    default: return true; // unknown schema dialect: host performs full validation
  }
}
/** Accept only a deterministically parseable JSON container, not expressions. */
function unwrap(value: unknown, type: "array" | "object"): unknown {
  if (type === "array" && Array.isArray(value) && value.length === 1 && typeof value[0] === "string") {
    const v = unwrap(value[0], type);
    return Array.isArray(v) ? v : value;
  }
  if (typeof value !== "string") return value;
  const text = value.trim();
  for (const candidate of [text, ...(text.startsWith("'") && text.endsWith("'") ? [text.slice(1,-1)] : [])]) {
    try {
      let out: unknown = JSON.parse(candidate);
      if (typeof out === "string") out = JSON.parse(out);
      if (matches(out,type)) return out;
    } catch { /* invalid JSON is not an instruction to guess */ }
  }
  return value;
}
function pathKey(base: string, key: string): string {
  return base + "." + key.replace(/[^a-zA-Z0-9_.-]/g,"?").slice(0,64);
}
function walk(value: unknown, schema: Dict, at: string, depth: number, count: {n:number}): unknown {
  if (++count.n > MAX_NODES || depth > MAX_DEPTH) throw new InvalidShape(at + ": structured input exceeds validation budget");
  const types = expectedTypes(schema);
  const nonNull = types.filter(t=>t!=="null");
  // Only unwrap if the schema unambiguously requires a container; a string
  // alternative means a literal string is valid and must not be changed.
  if (nonNull.length === 1 && (nonNull[0] === "array" || nonNull[0] === "object") && value !== null) {
    // A valid array<string> must remain unchanged. Unwrap a one-string array
    // only when its item schema explicitly requires an object or array.
    const itemTypes = expectedTypes(object(schema.items) ?? {}).filter(t=>t!=="null");
    const unambiguousStructuredItem = itemTypes.length===1 && (itemTypes[0]==="object" || itemTypes[0]==="array");
    if (!Array.isArray(value) || nonNull[0] !== "array" || unambiguousStructuredItem) {
      value = unwrap(value, nonNull[0]);
    }
  }
  if (types.length && !types.some(t=>matches(value,t))) throw new InvalidShape(at + ": expected " + types.join(" or "));
  if ("const" in schema && !isDeepStrictEqual(value,schema.const)) throw new InvalidShape(at + ": const mismatch");
  if (Array.isArray(schema.enum) && !schema.enum.some(v=>isDeepStrictEqual(v,value))) throw new InvalidShape(at + ": enum mismatch");
  if (Array.isArray(value)) {
    if (typeof schema.minItems==="number" && value.length<schema.minItems) throw new InvalidShape(at + ": too few items");
    if (typeof schema.maxItems==="number" && value.length>schema.maxItems) throw new InvalidShape(at + ": too many items");
    const items=object(schema.items);
    if (items) return value.map((v,i)=>walk(v,items,at+"["+i+"]",depth+1,count));
    return value;
  }
  const record=object(value);
  if(record) {
    const props=object(schema.properties)??{};
    if(Array.isArray(schema.required))for(const key of schema.required)if(typeof key==="string"&&!Object.hasOwn(record,key))throw new InvalidShape(pathKey(at,key)+": required field missing");
    const extra=object(schema.additionalProperties);
    return Object.fromEntries(Object.entries(record).map(([k,v])=>{
      const child=Object.hasOwn(props,k)?object(props[k]):undefined;
      if(child)return [k,walk(v,child,pathKey(at,k),depth+1,count)];
      if(schema.additionalProperties===false&&!schema.patternProperties&&!Object.hasOwn(props,k))throw new InvalidShape(pathKey(at,k)+": field not allowed");
      return [k,extra?walk(v,extra,pathKey(at,k),depth+1,count):v];
    }));
  }
  // The host validates the remainder of JSON Schema (including refs/combinators).
  return value;
}
export function validateToolInput(schema: object | undefined, input: unknown):
  {ok:true;input:Record<string,unknown>} | {ok:false;reason:string} {
  if(!object(input)) return {ok:false,reason:"arguments must be an object"};
  try{
    const value=walk(input,object(schema)??{}, "arguments",0,{n:0});
    const out=object(value);
    return out?{ok:true,input:out}:{ok:false,reason:"arguments must be an object"};
  }catch(error){
    return {ok:false,reason:error instanceof InvalidShape?error.message:"argument validation failed"};
  }
}
