"use strict";
// Strict conversion for configured scheduling actions only. Relative dates
// are anchored to the tenant's configured zone, never the host timezone.
function resolveSchedule({date,time,timeZone,now=Date.now()}){
 if(typeof timeZone!=="string"||!timeZone.trim()||!Number.isFinite(now))return null;
 let fmt;
 try{fmt=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});}catch{return null;}
 function parts(ms){const p=Object.fromEntries(fmt.formatToParts(ms).map(x=>[x.type,x.value]));return [+p.year,+p.month,+p.day,+p.hour,+p.minute,+p.second];}
 if(typeof date!=="string"||typeof time!=="string")return null;
 let d=date.trim().toLowerCase(),y,m,day;
 if(d==="today"||d==="tomorrow"){
  const p=parts(now);const t=new Date(Date.UTC(p[0],p[1]-1,p[2]+(d==="tomorrow"?1:0)));
  y=t.getUTCFullYear();m=t.getUTCMonth()+1;day=t.getUTCDate();
 }else{
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(d);if(!match)return null;
  [,y,m,day]=match.map(Number);
 }
 if(y<1970||y>9999)return null;
 const t=/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(time.trim());if(!t)return null;
 let h=+t[1],min=+(t[2]||0);const mer=t[3]?.toLowerCase();
 if(min>59||mer&&(h<1||h>12)||!mer&&(!t[2]||h>23))return null;
 if(mer)h=h%12+(mer==="pm"?12:0);
 const nominal=Date.UTC(y,m-1,day,h,min);const check=new Date(nominal);
 if(check.getUTCFullYear()!==y||check.getUTCMonth()+1!==m||check.getUTCDate()!==day)return null;
 // Sample offsets surrounding the desired instant, then require exactly one
 // round-tripping match. Reject gaps and ambiguous fall-back clock times.
 const offsets=new Set();
 for(const delta of [-172800000,-86400000,0,86400000,172800000]){
  const probe=nominal+delta,p=parts(probe);offsets.add(Date.UTC(p[0],p[1]-1,p[2],p[3],p[4],p[5])-probe);
 }
 const matches=[...offsets].map(o=>nominal-o).filter(ms=>parts(ms).join(",")===[y,m,day,h,min,0].join(","));
 if(matches.length!==1||matches[0]<=now)return null;
 return Object.freeze({instant:new Date(matches[0]).toISOString(),timeZone:fmt.resolvedOptions().timeZone});
}
module.exports={resolveSchedule};
