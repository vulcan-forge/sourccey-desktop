"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {SidebarSection} from "./sidebar-section";
import {MessageSquare,MessagesSquare,ChevronLeft,History,Search,Trash2,X} from "lucide-react";
import type {useRobotWorkspace} from "../hooks/use-robot-workspace";

type Workspace=ReturnType<typeof useRobotWorkspace>;
type Line=Workspace["chats"][number]["messages"][number];
type Entry={id:string;time:number;title:string;messages:Line[]};

function redact(value:string){
  if(/-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:password|passwd|api[_ -]?key|secret|credential|access[_ -]?token|pairing code)\b|\b(?:sshpass|authorization)\b|(?:^|\n)\s*[\[{].*"(?:telemetry|observations?|points|jpegBase64)"/i.test(value))
    return "[private content omitted]";
  return value
    .replace(/(?:data:\S+;base64,)?[A-Za-z0-9+/=_-]{120,}/g,"[attachment]")
    .replace(/(?:bearer\s+|(?:password|passwd|api[_ -]?key|secret|credential|token|pairing code)["']?\s*(?:[:=]|is)?\s*["']?)\S+|(?:sk-|ghp_|github_pat_)[\w-]{10,}/gi,"[redacted]")
    .replace(/https?:\/\/[^/\s]+@/gi,"[redacted]@")
    .slice(0,4000);
}
// Archive only display fields. Never replay an archived message or restore
// attachments, raw tool results, control grants or pending actions.
function snapshot(chat:Workspace["chats"][number]):Entry{
  const messages=chat.messages.slice(-120).map(m=>{
    let text=m.text;
    if(m.role==="tool" && m.phase!=="Summary"){
      const [name,...lines]=text.split("\n");
      text=/^[\w ·.-]{1,80}$/.test(name??"")?name!:"Tool";
      if(["drive_robot","studio_controls","step_robot_joint"].includes(text)){
        try{
          const data=JSON.parse(lines.join("\n"));
          const args=data?.arguments??data?.studioRequest?.arguments;
          for(const key of ["action","direction","speed","duration_ms","side","joint","delta","target","step"]){
            const v=args?.[key];
            if(typeof v==="number" || (typeof v==="string" && /^[a-z_]{1,32}$/.test(v)))text+=" · "+key+" "+v;
          }
        }catch{/* An incomplete result only retains its label. */}
      }
    }
    const u=m.usage;
    const usage=u && Number.isSafeInteger(u.input) && u.input>=0 && Number.isSafeInteger(u.output) && u.output>=0
      ?{input:u.input,output:u.output}:undefined;
    return {id:m.id,role:m.role,phase:m.phase,at:m.at,model:m.model && redact(m.model),text:redact(text),usage};
  });
  let size=0;
  for(let i=messages.length-1;i>=0;i--){
    size+=JSON.stringify(messages[i]).length;
    if(size>60000){messages.splice(0,i+1);break;}
  }
  return {id:chat.id,title:redact(chat.messages.find(m=>m.role==="user")?.text??"Conversation").slice(0,80),
    time:messages.at(-1)?.at??Date.now(),messages};
}
function readArchive(key:string):Entry[]{
  try{
    const data=JSON.parse(localStorage.getItem(key)??"[]");
    return Array.isArray(data)?data.filter(c=>typeof c?.id==="string" && typeof c.title==="string" &&
      Array.isArray(c.messages) && c.messages.every((m:Line)=>typeof m?.text==="string" && (!m.model || typeof m.model==="string") &&
      (!m.phase || typeof m.phase==="string") && (!m.usage || (Number.isSafeInteger(m.usage.input)&&Number.isSafeInteger(m.usage.output))))).slice(0,40):[];
  }catch{return [];}
}

export function ChatHistory({w,owner,busy}:{w:Workspace;owner:string;busy:boolean}){
  const key=owner?"studio.chats.v1."+owner:"";
  const [entries,setEntries]=useState<Entry[]>([]);
  const [issue,setIssue]=useState(false);
  const [query,setQuery]=useState("");
  const [current,setCurrent]=useState("");
  const dialog=useRef<HTMLDialogElement>(null);
  const seen=useRef(new Map<string,Line[]>());
  const [clear,setClear]=useState(false);
  function save(rows:Entry[]){
    setEntries(rows);
    if(!key)return;
    try{
      if(rows.length)localStorage.setItem(key,JSON.stringify(rows));
      else localStorage.removeItem(key);
      setIssue(false);
    }catch{setIssue(true);}
  }
  useEffect(()=>{
    if(!key)return;
    setEntries(readArchive(key));
    const sync=(e:StorageEvent)=>{if(e.key===key || !e.key)setEntries(readArchive(key));};
    window.addEventListener("storage",sync);
    return ()=>window.removeEventListener("storage",sync);
  },[key]);
  useEffect(()=>{
    const changed=w.chats.filter(c=>c.messages.length && seen.current.get(c.id)!==c.messages);
    if(!changed.length)return;
    seen.current=new Map(w.chats.map(c=>[c.id,c.messages]));
    const ids=new Set(changed.map(c=>c.id));
    const prior=key?readArchive(key):entries;
    save([...changed.map(snapshot),...prior.filter(c=>!ids.has(c.id))].slice(0,40));
    // Persist on message changes only, independent of telemetry renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[w.chats,key]);
  function remove(id?:string){
    if(busy)return;
    if(id)seen.current.delete(id);else seen.current.clear();
    save(id?entries.filter(c=>c.id!==id):[]);
    w.removeHistory(id);
    setCurrent("");setClear(false);
  }
  const normalize=(v:string)=>v.toLowerCase().replaceAll("_"," ");
  const filtered=useMemo(()=>{
    const terms=normalize(query).split(/\s+/).filter(Boolean);
    return entries.filter(c=>{
      const index=normalize([c.title,...c.messages.flatMap(m=>[m.model,m.phase,m.text])].join(" "));
      return terms.every(t=>index.includes(t));
    });
  },[entries,query]);
  const item=entries.find(c=>c.id===current);
  const lines=item?item.messages:entries.flatMap(c=>c.messages);
  const replies=lines.filter(m=>m.role==="assistant" && m.model);
  const reported=replies.filter(m=>m.usage);
  const tokens=reported.reduce((n,m)=>n+m.usage!.input+m.usage!.output,0);
  function show(id=""){
    setQuery("");setClear(false);setCurrent(id);dialog.current?.showModal();
  }
  return <>
    <SidebarSection title="Conversations" icon={MessagesSquare} initial={false}>
      {entries.slice(0,4).map(entry=>
        <button type="button" className="side-recent" key={entry.id} title={entry.title} onClick={()=>show(entry.id)}>
          <MessageSquare size={14}/><span>{entry.title}</span>
        </button>)}
      <button type="button" className="side-add" onClick={()=>show()}>
        <History size={15}/>View all chats
      </button>
    </SidebarSection>
    <dialog ref={dialog} aria-label="Conversation history" className="studio-history" onClick={e=>{
      if(e.target===dialog.current)dialog.current.close();
    }}>
      <section>
        <header>
          {item && <button onClick={()=>setCurrent("")} aria-label="Back to conversations"><ChevronLeft size={17}/></button>}
          <strong>{item?.title??"Conversations"}</strong>
          <button aria-label="Close history" onClick={()=>dialog.current?.close()}><X size={17}/></button>
        </header>
        <div className="history-stats">
          <b>{replies.length.toLocaleString()} replies</b>
          {reported.length>0 && <span>{tokens.toLocaleString()} reported tokens · {reported.length} replies</span>}
          <small>{issue?"Couldn’t save changes to this device":!key?"Current session only":item?"Saved on this device · Read only":"On this device · Last 40 chats · Up to 120 messages each"}</small>
        </div>
        {!item && <label><Search size={16}/><input type="search" aria-label="Search conversations" value={query}
          placeholder="Search chats, models and tools" onChange={e=>setQuery(e.target.value)}/></label>}
        <div className="history-rows" key={current}>
          {item?item.messages.map(m=><article key={m.id}>
            <small>{m.model || m.phase || (m.role==="user"?"You":"Studio")}
              {m.usage && " · "+m.usage.input.toLocaleString()+" in · "+m.usage.output.toLocaleString()+" out"}</small>
            <p>{m.text}</p>
          </article>):filtered.map(c=><div key={c.id}>
            <button onClick={()=>{setClear(false);setCurrent(c.id);}}><span>{c.title}</span>
              <small>{new Date(c.time).toLocaleDateString()} · {c.messages.length} messages</small>
            </button>
            <button aria-label={"Delete "+c.title} disabled={busy} onClick={()=>remove(c.id)}><Trash2 size={15}/></button>
          </div>)}
          {!item && !filtered.length && <p>{query?"No matching conversations":"Your conversations will appear here."}</p>}
        </div>
        {!!entries.length && <footer>
          {item?<button disabled={busy} onClick={()=>remove(item.id)}>Delete conversation</button>:
            clear?<><button onClick={()=>setClear(false)}>Cancel</button><button disabled={busy} onClick={()=>remove()}>Delete all chats</button></>:
            <button disabled={busy} onClick={()=>setClear(true)}>Clear history</button>}
        </footer>}
      </section>
    </dialog>
  </>;
}
