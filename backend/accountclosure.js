// Operational shutdown for an account before its Firebase login is deleted.
//
// This does not decide how long statutory, payment, safety, or qualification records remain.
// It stops future work: an Operator leaves the fleet and scheduled Travel is cancelled. A
// current Travel blocks closure because removing either party during Travel would break the
// safety, communication, payment, and settlement paths.

const ACTIVE_STATUSES = new Set(['awaiting_payment', 'awaiting_assignment', 'assigned', 'accepted', 'arrived', 'onboard']);

async function recordsFor(db, collection, field, uid) {
  const snap = await db.collection(collection).where(field, '==', uid).get();
  return snap.docs || [];
}

// A Family ride can be booked by either party. Keep a single result per document
// because the booker may also appear in the nested party fields.
async function participantRecords(db, collection, uid, fields) {
  const groups=await Promise.all(fields.map(field=>recordsFor(db,collection,field,uid)));
  return [...new Map(groups.flat().map(d=>[d.ref.id,d])).values()];
}
const rideFields=['travelerUid','operatorId','party.guardianUid','party.teenUid'];
const scheduledFields=['travelerUid','party.guardianUid','party.teenUid'];
const scheduledSafe=new Set(['reserved','cancelled','payment_failed','no_operator','price_changed']);
const isActive=d=>ACTIVE_STATUSES.has(String(d.data()?.status||''));
const unsafeReservation=d=>!scheduledSafe.has(String(d.data()?.status||''));

async function closeOperationalAccount({ db, uid, now = Date.now() }) {
  if (!db) return { ok: false, code: 'database_unavailable' };
  if (!uid) return { ok: false, code: 'account_required' };

  const rides=await participantRecords(db,'rides',uid,rideFields);
  if(rides.some(isActive))return {ok:false,code:'active_travel'};

  const beforeFence = await participantRecords(db,'scheduled_rides',uid,scheduledFields);
  // A dispatching reservation can already have started an off-session Stripe charge. Do not
  // erase the only recovery pointer and then delete the owner's login.
  if(beforeFence.some(unsafeReservation))
    return {ok:false,code:'active_travel'};
  // Both paid-booking and scheduled-booking transactions read this server-only document.
  // A profile can be deleted by its owner; it must NOT be the authority for a closing fence.
  // An in-flight booking either commits before this write (caught by the rescan) or retries
  // after a conflict and sees closingAt. Operator assignment reads the offline fleet record.
  const fenced=await db.runTransaction(async(tx)=>{
    const fenceRef=db.collection('account_closures').doc(uid),opRef=db.collection('operators').doc(uid);
    const prior=await tx.get(fenceRef);
    if(prior.exists&&['deleting','auth_deleted'].includes(String(prior.data()?.state)))return false;
    const op=await tx.get(opRef);
    if(op.exists&&op.data()?.currentRideId)return false;
    tx.set(fenceRef,{closingAt:now,state:'closing',nextCheckAt:now+60_000},{merge:true});
    tx.set(opRef,{available:false,offlineAt:now,lat:null,lng:null},{merge:true});
    return true;
  });
  if(!fenced)return {ok:false,code:'active_travel'};
  const [afterRides,scheduled]=await Promise.all([
    participantRecords(db,'rides',uid,rideFields),
    participantRecords(db,'scheduled_rides',uid,scheduledFields),
  ]);
  if(afterRides.some(isActive)||scheduled.some(unsafeReservation))
    return {ok:false,code:'active_travel'};
  // A reservation committed before the fence but after the first query must also be
  // cancelled. The booking transaction prevents new reservations after the fence.
  let cancelledScheduled=0;
  // Serialize cancellation with the scheduler's reserved→dispatching claim. Even if the
  // reservation advanced after the scan above, the transaction refuses to delete it.
  for(const d of scheduled){
    if(d.data()?.status!=='reserved')continue;
    const removed=await db.runTransaction(async(tx)=>{
      const snap=await tx.get(d.ref);
      if(!snap.exists)return false;
      if(snap.data()?.status!=='reserved')return 'advanced';
      const row=snap.data();
      if(String(row.travelerUid||'')===String(uid)){
        tx.delete(d.ref);
      }else if(row.party?.teen===true&&[row.party.guardianUid,row.party.teenUid].map(String).includes(String(uid))){
        // Preserve the other booker's record/notification history; no payment is made.
        tx.update(d.ref,{status:'cancelled',cancelledAt:now,closedReason:'Family participant account closed.'});
      }else return 'advanced';
      return true;
    });
    if(removed==='advanced')return {ok:false,code:'active_travel'};
    if(removed)cancelledScheduled++;
  }
  // No new Family invites/acceptances or bookings can commit after the participant
  // fence. Mark all links, including previously revoked links used for continuation,
  // so the remaining participant cannot initiate a new ride with a deleted account.
  const links=await participantRecords(db,'family_links',uid,['guardianUid','teenUid']);
  for(const link of links){
    await db.runTransaction(async tx=>{
      const snap=await tx.get(link.ref),row=snap.exists?snap.data():null;
      if(!row||![row.guardianUid,row.teenUid].map(String).includes(String(uid)))return;
      tx.update(link.ref,{status:['active','invited'].includes(row.status)?'revoked':row.status,revokedAt:row.revokedAt||now,updatedAt:now,
        accountClosedAt:now,inviteTokenHash:null,inviteExpiresAt:null});
    });
  }
  // Marketing interest has no trip or accounting retention purpose; closing the account
  // also withdraws the voluntary county/coarse-area waitlist record.
  await db.collection('waitlist').doc(uid).delete();
  return { ok: true, cancelledScheduled };
}

module.exports = { ACTIVE_STATUSES, closeOperationalAccount };
