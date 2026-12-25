"use client";
import { useRef, useState } from "react";
import {Check, Copy, Mic, Volume2} from "lucide-react";
import styles from "./speech-panel.module.css";
import type {ReactNode} from "react";

export function SpeechPanel({busy,canSpeak,speak,speaker,microphone,transcript,clear,message}:{
  busy:boolean;canSpeak:boolean;speak:(text:string)=>void;
  speaker?:ReactNode;microphone:ReactNode;transcript:string;clear:()=>void;message:string;
}) {
  const [draft,setDraft]=useState("");
  const [copied,setCopied]=useState("");
  const [manual,setManual]=useState(false);
  const output=useRef<HTMLTextAreaElement>(null);
  async function copy(){
    try {
      await navigator.clipboard.writeText(transcript);
      setCopied(transcript); setManual(false);
    } catch {
      output.current?.focus();output.current?.select();setManual(true);
    }
  }
  return <section className={styles.panel} aria-label="Robot audio and events">
    <div className={styles.block}>
      <div className={styles.row}><h3><Volume2 size={17}/>Robot speaker</h3>{speaker}</div>
      <textarea aria-label="Speech" rows={2} maxLength={500} placeholder="Type what the robot should say"
        value={draft} onChange={e=>setDraft(e.target.value)}/>
      <div className={styles.row}>
        <small>{draft.length} / 500</small>
        <button type="button" className={styles.primary} disabled={!canSpeak||busy||!draft.trim()}
          onClick={()=>speak(draft.replace(/[\r\n\t]+/g," ").trim())}><Volume2 size={15}/>Speak</button>
      </div>
    </div>
    <div className={styles.block}>
      <h3><Mic size={17}/>Robot microphone</h3>
      {microphone}
      <small>English transcription on this PC. Nothing is sent to chat.</small>
      <textarea ref={output} aria-label="Robot transcript" readOnly rows={3} value={transcript}
        placeholder="Speech from the robot’s microphone will appear here."/>
      <div className={styles.row}>
        <button type="button" disabled={!transcript || busy} onClick={()=>{clear();setCopied("");setManual(false)}}>Clear</button>
        <button type="button" disabled={!transcript} onClick={copy}>
          {copied && copied===transcript ? <><Check size={15}/>Copied</> : <><Copy size={15}/>Copy transcript</>}
        </button>
      </div>
      {manual && <small>Text selected. Use your device’s Copy command.</small>}
      <div role="status" aria-live="polite">{message}</div>
    </div>
  </section>;
}
