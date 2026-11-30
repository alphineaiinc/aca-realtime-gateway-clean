const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const express=require('express');
const jwt=require('jsonwebtoken');
const {adminAuth}=require('../src/auth/adminAuth');
test('approved legacy routes deny wrong purpose before data access and keep payouts disabled',async()=>{
 const old=process.env.JWT_SECRET;process.env.JWT_SECRET='synthetic-test-only-not-a-real-credential';
 let reads=0;
 const filename=require.resolve('../src/routes/partnerLeaderboard');
 const source=fs.readFileSync(filename,'utf8');
 const mod={exports:{}};
 const fakeRequire=(id)=>{if(id==='../db/pool')return {query:async()=>{reads++;return {rows:[]}}};if(id==='../auth/adminAuth')return {adminAuth};if(id==='../security/ingressLimit')return {ingressLimit:()=> (_q,_s,n)=>n()};if(id==='../middleware/postgresRateLimit')return {createPostgresRateLimiter:()=> (_q,_s,n)=>n()};if(id==='../brain/utils/rewardEngine')return {rankPartners:x=>x};if(id==='../brain/utils/cryptoVault')return {};if(id==='fs')return {existsSync:()=>true};return require(id)};
 // Express expects handler promises to use the same native Promise as the router.
 vm.compileFunction(source,['require','module','__dirname'],{filename})(fakeRequire,mod,__dirname);
 const app=express();app.use(mod.exports);const server=app.listen(0,'127.0.0.1');
 try{await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 const token=(purpose)=>jwt.sign({role:'admin',purpose,sub:'fixture'},process.env.JWT_SECRET,{algorithm:'HS256',issuer:'alphine-ai',audience:'aca-admin',expiresIn:60});
 for(const path of ['/partner/leaderboard','/partner/payouts/admin']){const denied=await fetch(base+path,{headers:{Authorization:'Bearer '+token('wrong')}});assert.equal(denied.status,403);assert.equal(denied.headers.get('cache-control'),'no-store');}
 assert.equal(reads,0);
 const ok=await fetch(base+'/partner/leaderboard',{headers:{Authorization:'Bearer '+token('platform_admin')}});assert.equal(ok.status,200);assert.equal(reads,1);
 for(const path of ['/partner/payouts/request','/partner/payouts/admin/decision']){const r=await fetch(base+path,{method:'POST',headers:{Authorization:'Bearer '+token('platform_admin')}});assert.equal(r.status,503);}assert.equal(reads,1);
 }finally{await new Promise(r=>server.close(r));if(old===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=old;}
});
test('dashboard containment and monitoring binding',()=>{const html=fs.readFileSync(require.resolve('../public/dashboard/index.html'),'utf8');assert.doesNotMatch(html,/insertAdjacentHTML|cdn\.jsdelivr|fetch\(/);assert.match(html,/authentication unavailable/);const index=fs.readFileSync(require.resolve('../index.js'),'utf8');assert.match(index,/adminAuth: requireAdmin/);assert.doesNotMatch(index,/function requireAdmin\(/);});
