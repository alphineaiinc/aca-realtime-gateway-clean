"use strict";
// Shared pure query boundary. Embeddings supplied by trusted server-side caller.
// This module has no provider imports, environment reads or network clients.
async function searchTenantEmbedding({query,tenantId,embedding,topK=5}={}){
 if(typeof query!=="function"||!Number.isSafeInteger(tenantId)||tenantId<1||!Array.isArray(embedding)||embedding.length<10||embedding.length>4096||!embedding.every(v=>typeof v==="number"&&Number.isFinite(v)))throw Error("INVALID_RETRIEVAL_INPUT");
 const limit=Math.min(20,Math.max(1,Math.trunc(Number(topK)||5)));
 const sql=`SELECT id,answer AS content,query_text AS title,'kb' AS source FROM public.kb_entries WHERE tenant_id=$1 AND embedding IS NOT NULL ORDER BY embedding <=> $2::vector LIMIT $3`;
 const result=await query(sql,[tenantId,"["+embedding.join(",")+"]",limit]);
 return result.rows||[];
}
module.exports={searchTenantEmbedding};
