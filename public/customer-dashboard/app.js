"use strict";
let token=null,generation=0;
const el=id=>document.getElementById(id);
const status=text=>{el("status").textContent=text;};
function clear(){el("rows").replaceChildren();el("history").replaceChildren();el("history-status").textContent="";}
function signOut(){generation++;token=null;clear();el("refresh").disabled=true;el("logout").disabled=true;status("Signed out.");}
async function post(path,body){
 const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),cache:"no-store",credentials:"omit"});
 if(!r.ok)throw Error("request_failed");return r.json();
}
async function refresh(){
 const current=++generation,auth=token;clear();if(!auth)return;
 try{
 const r=await fetch("/tenant/request-overview",{headers:{Authorization:"Bearer "+auth},cache:"no-store",credentials:"omit"});
 if(current!==generation)return;
 if(r.status===401){signOut();status("Sign in again.");return;}
 if(!r.ok)throw Error("unavailable");
 const data=await r.json();if(current!==generation)return;
 if(data.coverage!=="recorded_requests_only"||!Array.isArray(data.requests))throw Error("invalid");
 for(const item of data.requests){const row=document.createElement("tr");for(const key of ["id","workflow","intent","recordedAt","status","notificationStatus"]){const cell=document.createElement("td");cell.textContent=String(item[key]??"");row.append(cell);}el("rows").append(row);}
 status(data.requests.length+" recorded requests shown. Availability and fulfillment are not confirmed.");
 try{
  const h=await fetch("/tenant/call-history",{headers:{Authorization:"Bearer "+auth},cache:"no-store",credentials:"omit"});
  if(current!==generation)return;
  if(h.status===401){signOut();status("Sign in again.");return;}
  if(!h.ok)throw Error("history_unavailable");
  const history=await h.json();if(current!==generation)return;
  if(history.coverage!=="metered_calls_only"||!Array.isArray(history.calls))throw Error("invalid");
  for(const item of history.calls){const row=document.createElement("tr");for(const key of ["recordedAt","voiceSeconds","requestId","workflow","intent","requestStatus"]){const cell=document.createElement("td");cell.textContent=String(item[key]??"");row.append(cell);}el("history").append(row);}
  el("history-status").textContent=history.calls.length+" metered calls shown.";
 }catch{if(current===generation){el("history").replaceChildren();el("history-status").textContent="Call history unavailable.";}}
 }catch{if(current===generation){clear();status("Request overview unavailable.");}}
}
el("login").addEventListener("submit",async e=>{e.preventDefault();signOut();const current=generation;try{await post("/tenant/login/start",{email:el("email").value});if(current===generation)status("If eligible, a sign-in code will be sent.");}catch{if(current===generation)status("Sign-in unavailable.");}});
el("redeem").addEventListener("submit",async e=>{e.preventDefault();signOut();const current=generation,code=el("code").value;el("code").value="";try{const data=await post("/tenant/login/redeem",{token:code});if(current!==generation)return;if(typeof data.token!=="string"||!data.token)throw Error("invalid");token=data.token;el("refresh").disabled=false;el("logout").disabled=false;await refresh();}catch{if(current===generation)status("Sign-in unsuccessful.");}});
el("refresh").addEventListener("click",refresh);el("logout").addEventListener("click",signOut);
window.addEventListener("pagehide",signOut);
