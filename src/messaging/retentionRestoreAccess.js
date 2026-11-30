"use strict";
// Dedicated restored-data reader. No production routing or access activation.
function createRestoreAccess({pool,syntheticEnabled=false,expectedTenantId,expectedCheckpoint,expectedDigest}={}){
 return async function read({tenantId,account,messageId}={}){
  if(syntheticEnabled!==true)return {status:"disabled"};
  if(!Number.isSafeInteger(expectedTenantId)||expectedTenantId<1||tenantId!==expectedTenantId||!Number.isSafeInteger(expectedCheckpoint)||expectedCheckpoint<1||typeof expectedDigest!=="string"||!(/^[a-f0-9]{64}$/).test(expectedDigest)||typeof account!=="string"||typeof messageId!=="string")return {status:"denied"};
  try{
   const r=await pool.query(`SELECT r.body FROM public.aca_whatsapp_replies r
    JOIN public.aca_retention_fixture_restore_receipt s USING(tenant_id)
    JOIN public.aca_retention_fixture_policy p USING(tenant_id)
    JOIN public.aca_retention_fixture_message_hold h ON h.tenant_id=r.tenant_id AND h.account_id=r.account_id AND h.message_id=r.message_id
    WHERE r.tenant_id=$1 AND r.account_id=$2 AND r.message_id=$3 AND s.checkpoint=$4 AND s.digest=$5 AND p.enabled AND p.hold_status='clear' AND h.hold_status='clear' AND r.body IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM public.aca_retention_fixture_tombstones t WHERE t.tenant_id=r.tenant_id AND t.account_id=r.account_id AND t.message_id=r.message_id)`,[tenantId,account,messageId,expectedCheckpoint,expectedDigest]);
   return r.rowCount===1?{status:"fixture_read",body:r.rows[0].body}:{status:"denied"};
  }catch{return {status:"denied"};}
 };
}
module.exports={createRestoreAccess};
