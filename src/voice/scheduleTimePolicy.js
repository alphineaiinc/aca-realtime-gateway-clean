"use strict";
function scheduleTimeZone(timeZone) {
 if (typeof timeZone !== "string" || !/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+)$/.test(timeZone)) return null;
 try { return new Intl.DateTimeFormat("en-CA", { timeZone }).resolvedOptions().timeZone; }
 catch { return null; }
}

function resolveSchedule({date,time,timeZone}){
 timeZone=scheduleTimeZone(timeZone);
 if(!timeZone)return null;
 const fmt=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
 function parts(ms){const p=Object.fromEntries(fmt.formatToParts(ms).map(x=>[x.type,x.value]));return [+p.year,+p.month,+p.day,+p.hour,+p.minute,+p.second];}
 if(typeof date!=="string"||typeof time!=="string")return null;
 const match=/^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date.trim());
 if(!match)return null;
 const [,y,m,day]=match.map(Number);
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
 if(matches.length!==1)return null;
 return Object.freeze({instant:new Date(matches[0]).toISOString(),timeZone:fmt.resolvedOptions().timeZone});
}
module.exports={resolveSchedule,scheduleTimeZone};
