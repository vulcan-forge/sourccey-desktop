import {movementRequest} from "./voice-drive";

export const voiceArmsKey="voice_arm_joints";
export const armJoints=["wrist_roll","wrist_flex","elbow_flex","shoulder_pan","shoulder_lift"] as const;
type Joint=typeof armJoints[number];
type Side="left"|"right"|"both";
export type ArmRequest=
  | {kind:"lift";side:Side;units:number}
  | {kind:"target";side:Side;joint:Joint|"arm";target:number};
export type ArmReading={joint:string;before:number;target:number;after:number};
export type ArmRunner=(request:ArmRequest,signal:AbortSignal,background:boolean,source:"chat"|"voice")=>Promise<ArmReading[]>;

const numbers=["zero","one","two","three","four","five","six","seven","eight","nine","ten"];
function amount(word:string){
  const value=word.replace(/^(?:negative |minus |-)/,"");
  const n=/^\d{1,3}$/.test(value)?Number(value):numbers.indexOf(value);
  return n<0?NaN:n===0?0:value===word?n:-n;
}

function armRequest(text:string){
  return movementRequest(text).replace(/^let'?s (?=(?:lift|raise|lower) )/,"")
    .replace(/,? you (?:decide|choose)$/,"");
}

// Only the whole, newly entered request can select motors. In particular
// an arm direction never falls through to base steering or the Z column.
export function parseArm(text:string):ArmRequest|null{
  const request=armRequest(text).replace(/^(?:gently|slowly) /,"")
    .replace(/^(lift|raise|lower|move) (?:gently|slowly) /,"$1 ")
    .replace(/^(lift|raise|lower) (up|down) ((?:both |your |the |of |left |right )*arms?)\b/,"$1 $3 $2")
    .replace(/\b(?:a tiny amount|a tiny little bit|just a touch)\b/,"a tiny bit")
    .replace(/ (?:gently|slowly)(?= to | by |$)/,"")
    .replace(/\bboth (?:of )?(?:your |the )?arms\b/,"both arms");
  const lift=/^(lift|raise|lower|move) (?:your |the )?(left arm|right arm|both arms|arms)(?: (up|down))?(?: (?:by )?(.+))?$/.exec(request);
  if(lift && (lift[1]!=="move" || lift[3])){
    const [,verb,part,direction,size]=lift;
    const down=verb==="lower"||direction==="down";
    if((verb==="lower"&&direction==="up") || ((verb==="lift"||verb==="raise")&&direction==="down"))return null;
    const side=part==="left arm"?"left":part==="right arm"?"right":"both";
    const units=!size?3:/^(?:just )?a (?:tiny|small|wee) bit$/.test(size)?2:
        /^(?:just )?(?:a little(?: bit)?|a bit|slightly|a touch|a few units)$/.test(size)?3:
        amount(size.replace(/ units?$/,""));
    if(Number.isInteger(units)&&units>0&&units<=5)return {kind:"lift",side,units:down?-units:units};
    return null;
  }
  const to=/^(?:move|set|bring|return) (?:your |the )?(left|right|both) (?:arm )?(arms?|shoulder pan|shoulder lift|elbow(?: flex)?|wrist flex|wrist roll) to ((?:(?:negative |minus |-))?(?:[a-z]+|\d{1,3}))(?: units?)?$/.exec(request);
  if(!to)return null;
  const [,side,part,n]=to;
  const target=amount(n!);
  if(!Number.isInteger(target)||Math.abs(target)>100)return null;
  const joint=part==="arms"?"arm":part==="elbow"?"elbow_flex":part!.replace(" ","_");
  if(joint==="arm" && (target!==0 || (side==="both")!==(part==="arms")))return null;
  return {kind:"target",side:side as Side,joint:joint as Joint|"arm",target};
}

// A singular arm with no side is a question, never a motor request.
// Reuse the same anchored grammar and retain only the signed amount.
export function unspecifiedLift(text:string){
  const request=armRequest(text);
  if(!/^(?:(?:gently|slowly) )?(?:move|raise|lift|lower) (?:your |the |one |an )?arm\b/.test(request))return null;
  const parsed=parseArm(request.replace(/\b(?:your |the |one |an )?arm\b/,"left arm"));
  return parsed?.kind==="lift"?parsed.units:null;
}

export function armReply(text:string):Side|null{
  const request=movementRequest(text).replace(/,? please$/,"");
  const match=/^(?:the |your )?(left|right)(?: arm| one)?$/.exec(request);
  if(match)return match[1] as Side;
  return /^both(?: arms| of them)?$/.test(request)?"both":null;
}

// An abbreviated answer is meaningful only immediately after Studio asks
// for the missing side. Never derive a lift from arbitrary prior chat text.
export function liftReply(text:string,units:number):ArmRequest|null{
  const side=armReply(text);
  if(side)return {kind:"lift",side,units};
  const match=/^(?:your |the )?(left|right|both)(?: arm| arms| one)?(?:,? (?:by )?)(.+)$/.exec(armRequest(text));
  if(!match)return null;
  const part=match[1]==="both"?"both arms":match[1]+" arm";
  const parsed=parseArm((units>0?"raise ":"lower ")+part+" "+match[2]);
  return parsed?.kind==="lift"?parsed:null;
}

export function liftQuestion(text:string){
  return /^(?:did you|have you|did the robot) (?:actually |just )?(?:lift|raise|lifted|raised|move|moved) (?:your |the |both )?(?:(?:right|left) )?arms?(?: up)?(?: yet)?$/.test(movementRequest(text));
}

export const hostRejected="The robot rejected a command and stopped. Check the robot logs before starting a new control session.";
export function armFailure(message:string){
  // Use fixed local phrases for speech. Never read arbitrary device text aloud.
  if(/robot rejected (?:a )?command/i.test(message))return hostRejected;
  if(/start accepting actions/i.test(message))return "The robot stopped accepting actions. Check Robot logs.";
  if(/wait briefly before/i.test(message))return "Joint commands arrived too close together.";
  if(/jog no longer matches|position changed/i.test(message))return "The joint position changed during the move.";
  if(/waiting for fresh|fresh .*required|feedback|link recovered/i.test(message))return "The robot lost fresh joint feedback.";
  if(/expired|timed? ?out/i.test(message))return "The joint command timed out.";
  if(/another (driver|controller|source)/i.test(message))return "Another controller is using the robot.";
  if(/calibrated|limits/i.test(message))return "Check the arm calibration and joint limits.";
  return "Joint command failed. Check the Controls panel.";
}

export function describeArm(request:ArmRequest){
  const side=request.side==="both"?"both arms":request.side+" arm";
  if(request.kind==="lift")return (request.units>0?"Raise ":"Lower ")+side+" by "+Math.abs(request.units)+" units";
  return request.joint==="arm"?"Move "+side+" to zero · 5 joints per arm · Grippers unchanged":
    "Move "+side+" "+request.joint.replace("_"," ")+" to "+request.target+" units";
}

// Protocol 2 uses increasing lift on both shoulders. Check the calibrated
// lower endpoint before planning a move and reject out-of-range targets.
export function armTargets(request:ArmRequest,positions:Record<string,number>,park:Record<string,number>){
  const goals:Record<string,number>={};
  for(const side of ["left","right"] as const){
    if(request.side!=="both" && request.side!==side)continue;
    for(const joint of armJoints){
      if(request.kind==="lift"?joint!=="shoulder_lift":request.joint!=="arm"&&request.joint!==joint)continue;
      const key=side+"_"+joint+".pos";
      const value=positions[key];
      if(value==null||!Number.isFinite(value)||Math.abs(value)>100)throw Error("Check the "+side+" arm readings.");
      if(joint==="shoulder_lift" && park[key]!==-100)
        throw Error("Check the "+side+" shoulder calibration.");
      if(request.kind==="lift" && (
          !Number.isInteger(request.units)||!request.units||Math.abs(request.units)>5))
        throw Error("Check the "+side+" shoulder calibration.");
      const target=request.kind==="lift"?value+request.units:request.target;
      if(!Number.isFinite(target)||Math.abs(target)>100)throw Error("The "+side+" arm would exceed its range.");
      goals[key]=target;
    }
  }
  if(!Object.keys(goals).length)throw Error("No arm joint selected.");
  return goals;
}
