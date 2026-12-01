"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {searchTenantEmbedding}=require("../src/messaging/sharedTenantEmbedding");
test("shared retrieval binds verified tenant, finite vector and bounded limit",async()=>{
 let seen;const query=async(sql,args)=>{seen={sql,args};return {rows:[{content:"fixture"}]}};
 const embedding=Array(10).fill(0.5);
 assert.deepEqual(await searchTenantEmbedding({query,tenantId:17,embedding,topK:999}),[{content:"fixture"}]);
 assert.match(seen.sql,/WHERE tenant_id=\$1 AND embedding IS NOT NULL ORDER BY embedding <=> \$2::vector LIMIT \$3/);
 assert.deepEqual(seen.args,[17,"["+embedding.join(",")+"]",20]);
 for(const v of [0,-1,"17",Infinity])await assert.rejects(searchTenantEmbedding({query,tenantId:v,embedding}));
 await assert.rejects(searchTenantEmbedding({query,tenantId:17,embedding:[...embedding,NaN]}));
});
