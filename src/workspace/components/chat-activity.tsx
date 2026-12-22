"use client";
import {useMemo,useState} from "react";
import {Activity,ChevronDown,Search,TextQuote} from "lucide-react";
import {HarnessTrace} from "../harness/trace";
import Image from "next/image";

type Trace={name:string;result:unknown};
type Message={usage?:{input:number;output:number};id:string;role:string;text:string;model?:string;image?:string;phase?:string;at?:number};

// Keep trace text in this chat only. No image bytes, credentials, private
// model fields or large binary payloads in the searchable representation.
function printable(key:string,value:unknown) {
  if(/jpegBase64|authorization|password|secret|api[_-]?key|token|credential|encrypted|reasoning|thinking|signature|^points$|^base64$/i.test(key))return undefined;
  if(typeof value==="string")return value.replace(/Bearer\s+\S+/gi,"[redacted]").slice(0,3500);
  return value;
}
export function traceMessage(tool:Trace, phase?:string) {
  const data=tool.result as {error?:unknown;status?:unknown;jpegBase64?:unknown}|null;
  const text=JSON.stringify(data,printable,2)??"";
  return {role:"tool" as const,at:Date.now(),text:tool.name+"\n"+(text.length>16000?text.slice(0,16000)+"\n…":text),
    phase:phase??(data?.status==="completed"?"Completed":data?.status==="submitted"?"Submitted":data?.status==="reported"?"Reported":data?.error || data?.status==="failed"?"Failed":data?.status==="proposed"?"Proposed":"Returned"),
    image:typeof data?.jpegBase64==="string"?"data:image/jpeg;base64,"+data.jpegBase64:undefined};
}

export function summaryMessages(provider:string,items?:string[]) {
  if(provider!=="codex" || !Array.isArray(items))return [];
  return items.slice(0,4).filter(s=>typeof s==="string" && s.trim()).map(s=>({
    role:"tool" as const,at:Date.now(),phase:"Summary",text:"Codex summary\n"+s.slice(0,1200)
  }));
}

function TraceRow({message,searching}:{message:Message;searching:boolean}) {
  const split=message.text.indexOf("\n");
  const summary=message.phase==="Summary";
  const name=split<0?"Tool result":message.text.slice(0,split);
  const detail=message.text.slice(split+1);
  return <details className="tool-trace" open={searching || undefined}>
    <summary>
      {summary?<TextQuote size={15}/>:<Activity size={15}/>}
      <span>{name}</span>
      {!summary && <small data-phase={message.phase}>{message.phase??"Returned"}</small>}
      {message.at && <time>{new Date(message.at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</time>}
      <ChevronDown size={13}/>
    </summary>
    {summary?<p>{detail}</p>:<pre>{detail}</pre>}
    {!summary && <HarnessTrace text={message.text}/>}
    {message.image && <Image unoptimized width={480} height={270} src={message.image} alt="Robot camera observation"/>}
  </details>;
}

export function Conversation({messages,model}:{messages:Message[];model?:string}){
  const [query,setQuery]=useState("");
  const rows=useMemo(()=>messages.map(m=>({message:m,index:[m.text,m.phase,m.model].join(" ").toLowerCase().replaceAll("_"," ")})),[messages]);
  const words=query.trim().toLowerCase().replaceAll("_"," ").split(/\s+/).filter(Boolean);
  const results=words.length ? rows.filter(r=>words.every(word=>r.index.includes(word))) : rows;
  return <>
    {messages.some(m=>m.role==="tool") && <label className="studio-trace-search">
      <Search size={14}/><input type="search" aria-label="Search chat and activity" placeholder="Search chat and activity"
        value={query} onChange={e=>setQuery(e.currentTarget.value)}
        onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();setQuery("");}}}/>
      {!!words.length && <span role="status">{results.length} found</span>}
    </label>}
    {results.map(({message})=><div className={"message "+message.role} key={message.id}><div>
      {message.role==="tool"?<TraceRow message={message} searching={!!words.length}/>:<>
        {message.role==="assistant" && <strong>{message.model || model}</strong>}
        <p>{message.text}</p>
        {message.usage && Number.isSafeInteger(message.usage.input) && Number.isSafeInteger(message.usage.output) &&
          <small style={{opacity:.68}}>{message.usage.input.toLocaleString()} in · {message.usage.output.toLocaleString()} out · tokens</small>}
      </>}
    </div></div>)}
  </>;
}
