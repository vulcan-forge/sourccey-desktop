"use client";
import {useId,useState,useSyncExternalStore,type ReactNode} from "react";
import {ChevronDown,type LucideIcon} from "lucide-react";

function subscribe(notify:()=>void){
  window.addEventListener("storage",notify);
  window.addEventListener("studio-sidebar",notify);
  return ()=>{
    window.removeEventListener("storage",notify);
    window.removeEventListener("studio-sidebar",notify);
  };
}

export function SidebarSection({title,icon:Icon,children,initial=true}:{
  title:string; icon:LucideIcon; children:ReactNode; initial?:boolean;
}){
  const id=useId();
  const key="studio.sidebar."+title.toLowerCase();
  const [temporary,setTemporary]=useState(initial);
  const open=useSyncExternalStore(subscribe,()=>{
    try{
      const value=localStorage.getItem(key);
      return value===null?temporary:value==="open";
    }catch{return temporary;}
  },()=>initial);
  function toggle(){
    try{
      localStorage.setItem(key,open?"closed":"open");
      window.dispatchEvent(new Event("studio-sidebar"));
    }catch{setTemporary(!open);}
  }
  return <section className="side-section">
    <button type="button" className="side-heading" aria-expanded={open} aria-controls={id} onClick={toggle}>
      <Icon size={16}/><span>{title}</span>
      <ChevronDown className="side-chevron" size={14}/>
    </button>
    <div className="side-content" id={id} hidden={!open}>{children}</div>
  </section>;
}
