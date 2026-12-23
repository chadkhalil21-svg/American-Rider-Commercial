'use strict';
// Guideline 1.2: private Travel threads still require moderation and participant control.
// No message content leaves this service for classification. This conservative offline
// filter rejects only high-confidence standalone abuse and directly addressed threats.
// It deliberately permits reports of danger and medical/emergency communication.
const {createHash}=require('node:crypto');
const {authorizeTravelMessage}=require('./travel-message-policy');
const BLOCKS='travel_message_blocks';
const uid=v=>typeof v==='string'?v:'';
const digest=v=>createHash('sha256').update(v).digest('hex');
const pairKey=(a,b)=>digest(JSON.stringify([a,b].sort()));
const participantIds=r=>[...new Set([uid(r?.travelerUid),uid(r?.operatorId),uid(r?.party?.teen?r.party.guardianUid:r?.guardianUid)].filter(Boolean))];
const normalize=v=>String(v||'').normalize('NFKC').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g,'').trim().toLowerCase().replace(/\s+/g,' ');
const abusive=[
 /^(?:i will kill you|te voy a matar|je vais te tuer|ich werde dich töten|ti ucciderò)[.!?]*$/u,
 /^(?:fuck you|go fuck yourself|you (?:are a |are an |are )?(?:worthless piece of shit|fucking idiot))[.!?]*$/u,
 /^(?:jódete|vete a la mierda|eres un puto imbécil)[.!?]*$/u,
 /^(?:va te faire foutre|espèce de connard)[.!?]*$/u,
 /^(?:fick dich|du scheißidiot)[.!?]*$/u,
 /^(?:vaffanculo|sei un pezzo di merda)[.!?]*$/u,
];
const objectionable=text=>abusive.some(pattern=>pattern.test(normalize(text)));
const deny=(status,code)=>({ok:false,status,code});
async function persistModeratedMessage({db,rideId,sender,text,lostItemId=null,now=Date.now()}){
 if(!db||!rideId||!sender||typeof text!=='string'||!text.trim()||text.length>2000)return deny(400,'invalid_message');
 const rideRef=db.collection('rides').doc(rideId),messageRef=db.collection('messages').doc();
 return db.runTransaction(async tx=>{
  const snap=await tx.get(rideRef);
  if(!snap.exists)return deny(404,'no_travel');
  const ride=snap.data()||{};
  const permission=await authorizeTravelMessage({db,ride,uid:sender,lostItemId,readDoc:ref=>tx.get(ref)});
  if(!permission.ok)return permission;
  if(objectionable(text))return deny(422,'objectionable_message');
  // A shared thread broadcasts each send. If sender and a recipient have a
  // blocked pair, reject that send; an uninvolved third participant may still send.
  // Emergency, tracking, pickup and human support are separate.
  const ids=participantIds(ride);
  for(const recipient of ids.filter(id=>id!==sender)){
   const blocked=await tx.get(db.collection(BLOCKS).doc(pairKey(sender,recipient)));
   if(blocked.exists)return deny(409,'conversation_blocked');
  }
  tx.create(messageRef,{rideId,tripNo:ride.tripNo||rideId,from:permission.from,
    senderUid:sender,travelerUid:ride.travelerUid||null,operatorId:ride.operatorId||null,
    guardianUid:ride.party?.teen?ride.party.guardianUid||null:null,lostItemId:permission.lostItemId,
    text,createdAt:now});
  return {ok:true,status:200,ride,permission};
 });
}
// All target identities come from the server-stamped message, never client-supplied UIDs.
// Historical messages predate senderUid; use their original stamped role/participant.
function reportTarget(message,reporter){
 if(!message||!message.rideId||!message.tripNo)return null;
 const ids=participantIds(message);
 const author=message.from==='traveler'?uid(message.travelerUid):message.from==='operator'?uid(message.operatorId):message.from==='guardian'?uid(message.guardianUid):'';
 if(!author||author===reporter||!ids.includes(reporter)||!ids.includes(author)||
    (message.senderUid&&message.senderUid!==author))return null;
 return {author,rideId:message.rideId,tripNo:message.tripNo};
}
async function reportTravelMessage({db,reporter,email,messageId,block=false,blockOnly=false,fileTicket,now=Date.now()}){
 if(!db||!reporter||typeof messageId!=='string'||!/^[a-zA-Z0-9_-]{1,150}$/.test(messageId))return deny(400,'invalid_report');
 const target=await db.runTransaction(async tx=>{
  const snap=await tx.get(db.collection('messages').doc(messageId));
  const context=snap.exists?reportTarget(snap.data(),reporter):null;
  if(!context)return null;
  const ride=await tx.get(db.collection('rides').doc(String(context.rideId)));
  if(!ride.exists||String(ride.data()?.tripNo||context.rideId)!==String(context.tripNo))return null;
  // Legacy messages lack senderUid. Only accept such a report when the original
  // stored participant fields match the authoritative ride; older reassigned threads
  // must be handled by general human support rather than guessing the target.
  const message=snap.data(),actual=ride.data()||{};
  if(!message.senderUid&&(uid(message.travelerUid)!==uid(actual.travelerUid)||
    uid(message.operatorId)!==uid(actual.operatorId)||
    uid(message.guardianUid)!==uid(actual.party?.teen?actual.party.guardianUid:null)))return null;
  // A fenced participant may still need to file a safety report; block preference
  // creation specifically requires both profiles and fences to be open.
  let blocked=false;
  if(block){
   const account=await tx.get(db.collection('users').doc(reporter));
   const fence=await tx.get(db.collection('account_closures').doc(reporter));
   const authorProfile=await tx.get(db.collection('users').doc(context.author));
   const authorFence=await tx.get(db.collection('account_closures').doc(context.author));
   if(account.exists&&!(fence.exists&&fence.data()?.closingAt)&&authorProfile.exists&&!(authorFence.exists&&authorFence.data()?.closingAt)){
   const ref=db.collection(BLOCKS).doc(pairKey(reporter,context.author));
   const previous=await tx.get(ref);
   if(!previous.exists)tx.create(ref,{participants:[reporter,context.author].sort(),blockedAt:now});
   blocked=true;
   }
  }
  return {...context,blocked};
 });
 if(!target)return deny(403,'report_unavailable');
 if(blockOnly)return {ok:target.blocked,status:target.blocked?200:409,code:target.blocked?'blocked':'block_unavailable',blocked:target.blocked,reported:false};
 // The content itself stays in the protected message record. Human support receives
 // reference identifiers, not a copy in email and never an external AI solver.
 let filed;
 try{filed=await fileTicket({uid:reporter,email,kind:'support',category:'safety',
   description:'Message abuse report. Review original message reference '+messageId+' in the protected Travel record.',
   trip:{no:target.tripNo,rideId:target.rideId},reason:'User-reported Travel message',
   idempotencyKey:'message-'+digest(messageId).slice(0,40)});}
 catch{filed=null;}
 return {ok:!!filed?.ok,status:filed?.ok?200:503,code:filed?.ok?'reported':'report_not_filed',
  caseNo:filed?.ok?filed.caseNo:null,blocked:target.blocked,reported:!!filed?.ok};
}
const BLOCK_ERASE_PAGE=100;
// These pair preferences have no ongoing function once either identity is deleted;
// retain separate safety reports and legally required case/Travel evidence.
async function purgeMessageBlocks({db,uid}){
 const snap=await db.collection(BLOCKS).where('participants','array-contains',uid).limit(BLOCK_ERASE_PAGE).get();
 const docs=snap.docs||[];
 for(const row of docs)await row.ref.delete();
 return {complete:docs.length<BLOCK_ERASE_PAGE,erased:docs.length};
}
module.exports={purgeMessageBlocks,BLOCK_ERASE_PAGE,BLOCKS,pairKey,participantIds,objectionable,persistModeratedMessage,reportTarget,reportTravelMessage};
