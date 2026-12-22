function normalize(transcript:string){
  return transcript.toLowerCase().replace(/’/g,"'").replace(/[,.!?;:–—-]+/g," ").trim().replace(/\s+/g," ");
}

// Only known greetings and transcriptions of Sourccey's name may precede a command.
export function stripVoiceIntro(text:string){
  return text.replace(/^(?:(?:excellent|awesome|great|nice|cool|perfect|thanks|thank you|alright|all right|okay|ok|so|now|well|um|uh|hey|hello|hi|sourccey|sushi|sussi|s(?:ou|o)r(?:s|c)(?:y|ey|ie|ee)|soresy|scorsy|source[ -]?e+)[,.!]* )+/,"");
}

function question(transcript:string){
  return stripVoiceIntro(normalize(transcript).replace(/^and /,""))
    .replace(/^(?:please )?(?:(?:can|could|would|will) you )?(?:please )?/,"")
    .replace(/(?: for me)?(?: right now| now)?(?: please)?$/,"");
}

export function nameQuestion(text:string){
  return /^(?:what(?:'s| is) (?:your|the robot's|this robot's) name|who are you|what are you called|tell me your name|introduce yourself)$/.test(question(text));
}

export function controlQuestion(text:string){
  return /^(?:why did (?:you|the robot) stop(?: moving)?|why (?:didn't|did not) you move(?: your arms?)?|are (?:your |both |the )?arms (?:ready|working|available)|(?:check |what is )?(?:your |the )?arm (?:status|readiness))$/.test(question(text));
}

export function jointQuestion(text:string){
  const read=question(text);
  // Match the entire read. Adding "and move", "reset" or a target must
  // never be mistaken for a request for the current values.
  return /^(?:what(?:'s| is| are)|where (?:is|are)|read|tell me|give me|report|check|list|show me)(?: (?:your|our|the|my|both|all|current|actual|of|and|left|right|shoulders?|pan|lift|elbows?|flex|wrists?|roll|arms?|grippers?|motors?|joints?|angles?|positions?|values?|readings?|are|is|at))+$/.test(read)
    && /\b(?:shoulders?|elbows?|wrists?|arms?|grippers?|joints?)\b/.test(read) ? read : "";
}

// Auto-sent speech never invokes the manual command router.
export function voiceIntent(transcript: string): "tools" | "telemetry" | "review" | "chat" {
  const text = normalize(transcript);
  const request = question(text)
    .replace(/\b(?:(?:the|my|your|our) )?(?:robot |studio )?tools?\b/, "tools");
  if (/^(?:(?:turn|switch) (?:on tools|tools (?:back )?on)|(?:enable|activate) tools|are tools (?:on|enabled|available))$/.test(request)) return "tools";
  const status = request.replace(/\b(?:(?:the|my|your|our) )?(?:robot |studio )?telemetry\b/, "telemetry");
  if (/^(?:telemetry(?: status)?|(?:is|check) telemetry(?: on| off| enabled| live| available| working)?|(?:turn|switch) (?:on telemetry|telemetry (?:back )?on)|(?:enable|activate) telemetry|how (?:can|do) i (?:enable telemetry|turn (?:telemetry on|on telemetry)))$/.test(status)) return "telemetry";
  if (controlQuestion(text)||jointQuestion(text)) return "chat";
  if (/\b(?:camera|see|look|photo|picture|snapshot|drive|forward|backward|move|follow|start|stop|arm|lift|reset|gripper|raise|lower|jog|execute|calibrat\w*|delete|install|open|enable|disable|rotate|spin|steer|pivot)\b/.test(text)) return "review";
  if (/^turn$|\bturn (?:on|off|to|a little|slightly)\b/.test(request)) return "review";
  if (/\bturn\b/.test(text) && /\b(?:left|right|around|clockwise|counterclockwise|degrees?|radians?|toward|towards|robot|wheels?|base|motors?|north|south|east|west)\b|\d/.test(text)) return "review";
  return "chat";
}
