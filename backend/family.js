// American Rider Family / Teen Travel — server-authoritative relationship and Travel policy.
const crypto = require('node:crypto');
const { adminDb, adminStatus } = require('./firebase-admin');

const COLLECTION='family_links';
const MIN_AGE=13, MAX_AGE=17;
const clean=(v,n=80)=>String(v||'').trim().replace(/\s+/g,' ').slice(0,n);
const code=()=>crypto.randomBytes(32).toString('hex');
const tokenHash=(v)=>crypto.createHash('sha256').update(String(v||'')).digest('hex');
const INVITE_TTL_MS=7*24*60*60*1000;

function ageOn(dob, now=Date.now()){
  if(typeof dob!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const d=new Date(dob+'T00:00:00Z');
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==dob) return null;
  const n=new Date(now); let a=n.getUTCFullYear()-d.getUTCFullYear();
  if(n.getUTCMonth()<d.getUTCMonth() || (n.getUTCMonth()===d.getUTCMonth()&&n.getUTCDate()<d.getUTCDate())) a--;
  return a;
}
// One transaction reads both participants' closure fences and the authoritative
// link before creating a booking. A deleted/closing party cannot be booked for.
async function familyBookingDenial(tx,db,uid,party,now=Date.now(),verifiedContinuation=false){
 if(party?.teen!==true)return null;
 const guardian=String(party.guardianUid||''),teen=String(party.teenUid||'');
 if(!guardian||!teen||guardian===teen||![guardian,teen].includes(String(uid))||!party.familyLinkId)return 'family_authorization_required';
 for(const member of [guardian,teen]){
  const fence=await tx.get(db.collection('account_closures').doc(member));
  if(fence.exists&&fence.data()?.closingAt)return 'account_closing';
  const profile=await tx.get(db.collection('users').doc(member));
  if(!profile.exists)return 'family_account_unavailable';
 }
 const snap=await tx.get(db.collection(COLLECTION).doc(String(party.familyLinkId)));
 const link=snap.exists?snap.data():null;
 if(!link||link.accountClosedAt||String(link.guardianUid)!==guardian||String(link.teenUid)!==teen)return 'family_authorization_revoked';
 // Existing Smart continuation can survive ordinary consent revocation/age-out,
 // but must not survive deletion of a participant's identity.
 if(verifiedContinuation)return null;
 const age=ageOn(link.teenDob,now);
 return link.status==='active'&&age!==null&&age>=MIN_AGE&&age<=MAX_AGE?null:'family_authorization_revoked';
}
async function familyAccountOpen(tx,db,uid){
 const fence=await tx.get(db.collection('account_closures').doc(String(uid)));
 const profile=await tx.get(db.collection('users').doc(String(uid)));
 return !(fence.exists&&fence.data()?.closingAt)&&profile.exists;
}
async function createFamilyInvite({guardianUid,guardianName,teenName,teenEmail,teenDob,now=Date.now()}){
 const db=adminDb(); if(!db)return {ok:false,reason:adminStatus().reason};
 const age=ageOn(teenDob,now); if(age===null||age<MIN_AGE||age>MAX_AGE)return {ok:false,reason:'Teen Traveler must be 13–17.'};
 const ref=db.collection(COLLECTION).doc();
 const inviteToken=code();
 const created=await db.runTransaction(async tx=>{
  if(!await familyAccountOpen(tx,db,guardianUid))return false;
  tx.set(ref,{guardianUid:String(guardianUid),guardianName:clean(guardianName),teenUid:null,teenName:clean(teenName),teenEmail:clean(teenEmail,160).toLowerCase(),teenDob:String(teenDob),status:'invited',inviteTokenHash:tokenHash(inviteToken),inviteExpiresAt:now+INVITE_TTL_MS,createdAt:now,updatedAt:now,revokedAt:null});return true;
 });
 if(!created)return {ok:false,reason:'Account unavailable or closing.'};
 return {ok:true,id:ref.id,inviteToken};
}
async function acceptFamilyInvite({id,inviteToken,teenUid,teenEmail,emailVerified=false,now=Date.now()}){
 const db=adminDb(); if(!db)return {ok:false,reason:adminStatus().reason};
 const ref=db.collection(COLLECTION).doc(String(id));
 return db.runTransaction(async tx=>{const s=await tx.get(ref);if(!s.exists)return {ok:false,reason:'invite not found'};const x=s.data()||{};
  if(x.status!=='invited'||x.inviteTokenHash!==tokenHash(inviteToken)||!teenUid||Number(x.inviteExpiresAt||0)<now)return {ok:false,reason:'invite invalid'};
  if(!emailVerified||!teenEmail||String(x.teenEmail||'').toLowerCase()!==String(teenEmail).trim().toLowerCase())return {ok:false,reason:'Invite must be accepted by the verified Teen account it was addressed to.'};
  if(String(x.guardianUid)===String(teenUid))return {ok:false,reason:'Guardian and Teen accounts must be different.'};
  if((ageOn(x.teenDob,now)||0)<MIN_AGE||(ageOn(x.teenDob,now)||99)>MAX_AGE)return {ok:false,reason:'Teen Traveler is not eligible.'};
  if(!await familyAccountOpen(tx,db,x.guardianUid)||!await familyAccountOpen(tx,db,teenUid))return {ok:false,reason:'Account unavailable or closing.'};
  tx.set(ref,{teenUid:String(teenUid),status:'active',inviteTokenHash:null,inviteExpiresAt:null,acceptedAt:now,updatedAt:now},{merge:true});return {ok:true,id:ref.id};
 });
}
async function revokeFamilyLink({id,guardianUid,now=Date.now()}){
 const db=adminDb();if(!db)return {ok:false,reason:adminStatus().reason};const ref=db.collection(COLLECTION).doc(String(id));
 const revoked=await db.runTransaction(async tx=>{
  const s=await tx.get(ref);if(!s.exists||String(s.data()?.guardianUid)!==String(guardianUid))return false;
  tx.set(ref,{status:'revoked',revokedAt:now,updatedAt:now},{merge:true});return true;
 });
 if(!revoked)return {ok:false,reason:'not authorized'};
 // Revocation governs future Teen Travel. A Teen already onboard is never stranded by
 // administrative relationship changes; underway Travels retain their existing safety envelope.
 let cancelledScheduledTravels=0,pendingScheduledTravels=0;
 for(let page=0;page<20;page++){
  const q=await db.collection('scheduled_rides').where('party.familyLinkId','==',String(id)).where('status','==','reserved').limit(100).get();
  if(!q.docs.length)break;
  for(const d of q.docs){
   const disposition=await db.runTransaction(async tx=>{
    const current=await tx.get(d.ref);const row=current.exists?current.data():null;
    if(String(row?.party?.familyLinkId)!==String(id))return 'unchanged';
    if(row.status==='reserved'){
     tx.update(d.ref,{status:'cancelled',cancelledAt:now,closedReason:'Family authorization revoked.'});return 'cancelled';
    }
    if(row.status==='dispatching'){
     tx.update(d.ref,{cancelRequestedAt:now,closedReason:'Family authorization revoked during dispatch.'});return 'pending';
    }
    return 'unchanged';
   });
   if(disposition==='cancelled')cancelledScheduledTravels++;
   if(disposition==='pending')pendingScheduledTravels++;
  }
 }
 const active=await db.collection('scheduled_rides').where('party.familyLinkId','==',String(id)).where('status','==','dispatching').limit(100).get();
 for(const d of active.docs){
  const pending=await db.runTransaction(async tx=>{
   const s=await tx.get(d.ref);if(!s.exists||s.data().status!=='dispatching'||String(s.data().party?.familyLinkId)!==String(id)||s.data().cancelRequestedAt)return false;
   tx.update(d.ref,{cancelRequestedAt:now,closedReason:'Family authorization revoked during dispatch.'});return true;
  });
  if(pending)pendingScheduledTravels++;
 }
 const remaining=await db.collection('scheduled_rides').where('party.familyLinkId','==',String(id)).where('status','==','reserved').limit(1).get();
 const overCapacity=active.docs.length===100||remaining.docs.length>0;
 return {ok:!overCapacity,cancelledScheduledTravels,pendingScheduledTravels,
  ...(overCapacity?{reason:'Family authorization revoked, but scheduled reservations require Operations reconciliation'}:{})};
}
async function listFamilyLinks({uid,now=Date.now()}){const db=adminDb();if(!db)return {ok:false,reason:adminStatus().reason};const [g,t]=await Promise.all([db.collection(COLLECTION).where('guardianUid','==',String(uid)).get(),db.collection(COLLECTION).where('teenUid','==',String(uid)).get()]);const seen=new Map();for(const d of [...g.docs,...t.docs]){const x={id:d.id,...d.data()};seen.set(d.id,{id:d.id,status:x.status,role:String(x.guardianUid)===String(uid)?'guardian':'teen',guardianName:x.guardianName,teenName:x.teenName,eligible:x.status==='active'&&ageOn(x.teenDob,now)>=MIN_AGE&&ageOn(x.teenDob,now)<=MAX_AGE,inviteExpiresAt:x.status==='invited'?x.inviteExpiresAt:null});}return {ok:true,links:[...seen.values()]};}
async function activeFamilyLink({id,guardianUid=null,teenUid=null,now=Date.now()}){
 const db=adminDb();if(!db)return null;const s=await db.collection(COLLECTION).doc(String(id)).get();if(!s.exists)return null;const x={id:s.id,...s.data()};
 const age=ageOn(x.teenDob,now);
 if(x.accountClosedAt||x.status!=='active'||age===null||age<MIN_AGE||age>MAX_AGE)return null;
 if(guardianUid&&String(x.guardianUid)!==String(guardianUid))return null;if(teenUid&&String(x.teenUid)!==String(teenUid))return null;return x;
}
async function normalizeTeenParty({familyLinkId,requesterUid,bookerUid,journeyNo=null,now=Date.now()}){
 const requester=String(requesterUid), db=adminDb();
 // Smart Travel is one journey with two car legs. Once leg 1 has completed, leg 2 inherits
 // the exact server-stamped Family party from leg 1. A guardian revocation or eighteenth
 // birthday blocks NEW Teen Travel, but cannot strand a Teen at a transit interchange in a
 // journey American Rider has already undertaken to complete.
 if(journeyNo&&db){
  const q=await db.collection('rides').where('travelerUid','==',requester).where('tripNo','==',String(journeyNo).slice(0,24)).limit(1).get();
  const first=q.docs[0]?.data();
  if(first&&first.status==='completed'&&first.paymentIntentId&&first.party?.teen===true&&!first.journeyNo&&String(first.party.familyLinkId)===String(familyLinkId)){
   const p=first.party;
   if(requester===String(p.guardianUid)||requester===String(p.teenUid))return {ok:true,party:{...p,continuedFromJourneyNo:String(journeyNo)}};
  }
 }
 const link=await activeFamilyLink({id:familyLinkId,now});if(!link)return {ok:false,code:'family_authorization_required',error:'An active Family authorization is required.'};
 const guardian=String(link.guardianUid), teen=String(link.teenUid);
 if(requester!==guardian&&requester!==teen)return {ok:false,code:'family_authorization_required',error:'This Family authorization does not belong to this account.'};
 if(String(bookerUid)!==guardian&&String(bookerUid)!==teen)return {ok:false,code:'family_authorization_required',error:'Invalid Family Booker.'};
 return {ok:true,party:{mode:'teen',travelerName:link.teenName,bookerName:link.guardianName,bookedForAnother:requester===guardian,teen:true,familyLinkId:link.id,guardianUid:guardian,teenUid:teen,guardianName:link.guardianName,pinRequired:true,guardianTracking:true,guardianMessaging:true}};
}


async function listGuardianActiveTravels({guardianUid}){
 const db=adminDb();if(!db)return {ok:false,reason:adminStatus().reason};
 const q=await db.collection('rides').where('party.guardianUid','==',String(guardianUid))
   .where('status','in',['assigned','accepted','arrived','onboard']).limit(100).get();
 const active=[];
 for(const d of q.docs){const r=d.data()||{};if(r.party?.teen===true&&String(r.party?.guardianUid)===String(guardianUid))active.push({id:d.id,tripNo:r.tripNo||d.id,status:r.status,travelerName:r.party?.travelerName||'Teen Traveler',operatorName:r.operatorName||'',operatorId:r.operatorId||'',travelerUid:r.travelerUid||'',dep:r.dep||'',dest:r.dest||'',createdAt:Number(r.createdAt)||0});}
 active.sort((a,b)=>b.createdAt-a.createdAt);return {ok:true,travels:active,overCapacity:q.docs.length>=100};
}
async function sweepFamilyAgeOut({now=Date.now()}={}){
 const db=adminDb();if(!db)return {ok:false,reason:adminStatus().reason};
 const today=new Date(now);
 // YYYY-MM-DD birth dates sort chronologically in Firestore. The composite
 // status + teenDob index avoids reading EVERY active Family each hour.
 const cutoff=new Date(Date.UTC(today.getUTCFullYear()-18,today.getUTCMonth(),today.getUTCDate()))
   .toISOString().slice(0,10);
 // Read 101 solely to distinguish full completion from deferred age-outs.
 const due=await db.collection(COLLECTION).where('status','==','active')
   .where('teenDob','<=',cutoff).limit(101).get();
 let agedOut=0,cancelledScheduledTravels=0,invalidBirthDates=0,incomplete=due.docs.length>100;
 for(const d of due.docs.slice(0,100)){
  const x=d.data()||{},age=ageOn(x.teenDob,now);
  // Invalid legacy dates must remain visible for reconciliation, not report a successful sweep.
  if(age===null){incomplete=true;invalidBirthDates++;continue;}
  if(age<18)continue;
  let reservationsDrained=false;
  // All affected reservations must be reconciled BEFORE removing the Family
  // from the active index, or a 2,000-booking budget exhaustion would cause
  // later sweeps to overlook them forever.
  for(let page=0;page<20;page++){
   const reserved=await db.collection('scheduled_rides')
    .where('party.familyLinkId','==',String(d.id)).where('status','==','reserved').limit(100).get();
   if(!reserved.docs.length){reservationsDrained=true;break;}
   let changed=0;
   for(const r of reserved.docs){
    const cancelled=await db.runTransaction(async tx=>{
     const family=await tx.get(d.ref),link=family.exists?family.data():null;
     const currentAge=link?ageOn(link.teenDob,now):null;
     if(link?.status!=='active'||currentAge===null||currentAge<18)return false;
     const latest=await tx.get(r.ref),v=latest.exists?latest.data():null;
     if(v?.status!=='reserved'||v.party?.teen!==true||
       String(v.party?.familyLinkId)!==String(d.id))return false;
     tx.update(r.ref,{status:'cancelled',cancelledAt:now,closedReason:'Teen Traveler is no longer age-eligible.'});
     return true;
    });
    if(cancelled){changed++;cancelledScheduledTravels++;}
   }
   // A scheduler can race the query, but no stale record may be cancelled.
   // Uncertain residue remains visible to the NEXT maintenance pass.
   if(changed===0)break;
  }
  if(!reservationsDrained){incomplete=true;continue;}
  const updated=await db.runTransaction(async tx=>{
   const latest=await tx.get(d.ref),link=latest.exists?latest.data():null;
   // A guardian may revoke consent during maintenance. Never overwrite it
   // with an administrative aged_out state after our earlier query.
   if(!link||link.status!=='active')return false;
   const currentAge=ageOn(link.teenDob,now);
   if(currentAge===null)return 'invalid';
   if(currentAge<18)return false;
   tx.update(d.ref,{status:'aged_out',agedOutAt:now,updatedAt:now});
   return true;
  });
  if(updated==='invalid'){incomplete=true;invalidBirthDates++;}
  else if(updated)agedOut++;
 }
 return {ok:!incomplete,agedOut,cancelledScheduledTravels,invalidBirthDates,
  ...(incomplete?{reason:invalidBirthDates?'Invalid historical Family birth dates require Operations reconciliation; no invalid records were automatically aged out.':'Age-out reconciliation is not complete; remaining Families will be checked on the next bounded pass.'}:{})};
}
function operatorTeenView(p={}){return p.teen===true?{travelerName:clean(p.travelerName),bookedForAnother:p.bookedForAnother===true,teen:true,guardianName:clean(p.guardianName),pinRequired:true}:{travelerName:clean(p.travelerName||'Traveler'),bookedForAnother:p.bookedForAnother===true,teen:false};}
module.exports={familyBookingDenial,COLLECTION,MIN_AGE,MAX_AGE,ageOn,createFamilyInvite,acceptFamilyInvite,revokeFamilyLink,listFamilyLinks,activeFamilyLink,normalizeTeenParty,listGuardianActiveTravels,sweepFamilyAgeOut,operatorTeenView};
