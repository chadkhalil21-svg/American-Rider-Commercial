'use strict';
// Optional personal-data writes must share the deletion fence, and must not recreate
// data after Auth deletion and profile cleanup remove the fence. All reads occur
// before the transaction's write. A profile is required for these optional records.
async function optionalAccountDataDenial(tx,db,uid){
 const id=String(uid||'');
 if(!id)return 'account_unavailable';
 const fence=await tx.get(db.collection('account_closures').doc(id));
 if(fence.exists&&fence.data()?.closingAt)return 'account_closing';
 const profile=await tx.get(db.collection('users').doc(id));
 return profile.exists?null:'account_unavailable';
}
async function recordWaitlistInterest({db,uid,role,marketId,coarseArea,now=Date.now()}){
 if(!db||!uid)return {ok:false,code:'account_unavailable'};
 return db.runTransaction(async tx=>{
  const denial=await optionalAccountDataDenial(tx,db,uid);
  if(denial)return {ok:false,code:denial};
  tx.set(db.collection('waitlist').doc(String(uid)),{role,marketId,coarseArea,at:now},{merge:true});
  return {ok:true};
 });
}
module.exports={optionalAccountDataDenial,recordWaitlistInterest};
