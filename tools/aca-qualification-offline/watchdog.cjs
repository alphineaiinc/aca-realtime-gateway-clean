'use strict';
// Separate-process suspension implementation. Never starts compute.
// Not authorized for live use until independently qualified.
const {target,boundedCleanup}=require('./qualification.cjs');
async function run(token, startMs){
 if(typeof token!=='string'||!token.trim())throw Error('missing authorized local token');
 if(!Number.isSafeInteger(startMs)||startMs>Date.now()||Date.now()-startMs>30000)throw Error('invalid start');
 const cutoff=startMs+480000,deadline=startMs+600000;
 const base=`https://console.neon.tech/api/v2/projects/${target.project}/endpoints/${target.endpoint}`;
 async function request(url,method){const remaining=deadline-Date.now();if(remaining<=0)throw Error('deadline');const r=await fetch(url,{method,headers:{Authorization:`Bearer ${token}`},redirect:'error',signal:AbortSignal.timeout(Math.min(5000,remaining))});if(!r.ok)throw Error('provider request failed');return r.json();}
 await new Promise(r=>setTimeout(r,Math.max(0,cutoff-Date.now())));
 return boundedCleanup({suspend:()=>request(base+'/suspend','POST'),state:async()=>{const x=(await request(base,'GET')).endpoint;if(x?.id!==target.endpoint||x?.branch_id!==target.branch||x?.project_id!==target.project)throw Error('identity mismatch');return x.current_state;}},{deadline});
}
module.exports={run};
// No direct live entry point: an independently qualified supervisor must invoke run.
