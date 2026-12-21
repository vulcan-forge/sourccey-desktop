export type Person={x:number;y:number;w:number;h:number;score:number};
export type FollowMode="follow"|"find_left"|"find_right";
export type Direction="turn_left"|"turn_right"|"forward";
export type Scan={healthy?:boolean;age_s?:number;scan?:{timestamp_ns?:number;points?:unknown[]}};
export type Frame={image:Blob;at:number;scan?:Scan;scanAt:number};

export function followIntent(text:string){
  const q=text.toLowerCase().trim().replace(/[,.!?]/g,"").replace(/\s+/g," ");
  if(/^(stop|cancel|end) (following|tracking|follow)( me)?$/.test(q))return "cancel_follow";
  if(/^(?:please |can you |could you )?(?:follow|track|find) me(?: please)?$/.test(q))return "follow";
  const m=/^(?:please |can you )?(?:turn|look|rotate) (left|right) until you (?:see|find) me(?: (?:and )?(?:then )?(?:can you )?(?:follow|track) me)?$/.exec(q);
  return m?.[1]==="left"?"find_left":m?.[1]==="right"?"find_right":null;
}

export function plausible(p:Person){
  return [p.x,p.y,p.w,p.h,p.score].every(Number.isFinite) && p.score>=.55 &&
    p.x>=-.03 && p.y>=-.03 && p.w>.035 && p.h>.12 && p.x+p.w<=1.03 && p.y+p.h<=1.03;
}
// A short-lived geometric association, never biometric identification.
// Ambiguous detections and missed frames discard the selection.
export function associated(last:Person,people:Person[]){
  const p=people[0];
  if(people.length!==1 || !p || !plausible(p) || !plausible(last))return false;
  const intersection=Math.max(0,Math.min(p.x+p.w,last.x+last.w)-Math.max(p.x,last.x))*
    Math.max(0,Math.min(p.y+p.h,last.y+last.h)-Math.max(p.y,last.y));
  return intersection/(p.w*p.h+last.w*last.h-intersection)>.4 &&
    Math.abs(p.x+p.w/2-last.x-last.w/2)<.11;
}

// Use unfiltered LD19 measurements. The front arc is centred on raw 270°.
// These checks cannot establish clearance behind or beside the robot.
export function clearance(lidar?:Scan){
  const scan=lidar?.scan;
  if(!lidar?.healthy || !(typeof lidar.age_s==="number" && lidar.age_s>=0 && lidar.age_s<.3) ||
    !scan || !Number.isFinite(scan.timestamp_ns) || !Array.isArray(scan.points))return null;
  let min=Infinity;
  const bins=new Set<number>();
  for(const point of scan.points){
    if(!Array.isArray(point))continue;
    const [angle,d]=point;
    if(!Number.isFinite(angle) || !Number.isFinite(d) || d<=0 || angle<230 || angle>=310)continue;
    bins.add(Math.floor((angle-230)/10));
    min=Math.min(min,d);
  }
  return bins.size===8?min:null;
}

export function steering(p:Person):Direction|null{
  if(!plausible(p)||p.h>=.76 || p.y+p.h>=.99 || p.y<=.01)return null;
  const offset=p.x+p.w/2-.5;
  if(Math.abs(offset)>.115)return offset<0?"turn_left":"turn_right";
  return p.h<.56?"forward":null;
}
