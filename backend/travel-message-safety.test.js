'use strict';
const assert=require('node:assert/strict');
const {persistModeratedMessage,reportTravelMessage,pairKey,objectionable,BLOCKS}=require('./travel-message-safety');
function fakeDb(){
 const rows=new Map([['rides/r',{tripNo:'AR-R',status:'onboard',travelerUid:'t',operatorId:'o',party:{teen:true,guardianUid:'g'}}],
  ['users/t',{}],['users/o',{}],['users/g',{}]]);
 let id=0,tail=Promise.resolve();
 const ref=(name,id)=>({id,path:name+'/'+id});
 const db={collection(name){return {doc(idParam){return ref(name,idParam||'m'+(++id));}};},
  runTransaction(fn){const pending=tail.then(async()=>{const writes=[];
   const result=await fn({get:async r=>({exists:rows.has(r.path),data:()=>structuredClone(rows.get(r.path))}),
    create:(r,v)=>writes.push([r.path,structuredClone(v)])});
   for(const [path,value] of writes){assert(!rows.has(path),'create must not overwrite');rows.set(path,value);}
   return result;});tail=pending.catch(()=>{});return pending;}};
 return {db,rows};
}
(async()=>{
 const {db,rows}=fakeDb();
 const send=(sender,text)=>persistModeratedMessage({db,rideId:'r',sender,text,now:100});
 assert(objectionable('FUCK YOU!'));assert(objectionable('  f\u200buck you  '));
 assert(objectionable('te voy a matar'));
 for(const s of ['I need help, please stop','Someone said "fuck you" to me','I am having a medical emergency','Please meet me at the pickup point','No me siento seguro'])assert(!objectionable(s));
 assert.equal((await send('intruder','Hello')).code,'not_a_participant');
 assert.equal((await send('o','fuck you')).code,'objectionable_message');
 assert.equal([...rows.keys()].filter(k=>k.startsWith('messages/')).length,0);
 assert.equal((await send('o','Meet at the entrance')).ok,true);
 const id=[...rows.keys()].find(k=>k.startsWith('messages/')).split('/')[1];
 const cases=[];
 const fileTicket=async args=>{cases.push(args);return {ok:true,caseNo:'AR-CASE'};};
 const report=(reporter,opts={})=>reportTravelMessage({db,reporter,messageId:id,fileTicket,...opts});
 assert.equal((await report('intruder',{block:true})).status,403);
 assert.equal((await report('o',{block:true})).status,403);
 assert.equal(cases.length,0);
 assert.equal((await report('t')).reported,true);
 assert.equal(cases.length,1);assert(!JSON.stringify(cases[0]).includes('Meet at the entrance'),'no message body copied into email case');
 assert.equal((await report('g',{block:true,blockOnly:true})).blocked,true);
 assert.equal(cases.length,1,'blocking does not force a report');
 assert(rows.has(BLOCKS+'/'+pairKey('g','o')));
 assert.equal((await send('o','Hello again')).code,'conversation_blocked');
 assert.equal((await send('t','Hello')).ok,true,'uninvolved third participant can still send');
 assert.equal((await send('g','Hello')).code,'conversation_blocked');
 assert.equal(rows.get('rides/r').status,'onboard','block does not cancel or alter active Travel');
 const again=await report('g',{block:true,blockOnly:true});assert.equal(again.blocked,true);
 const unavailable=await report('t',{block:true,fileTicket:async()=>({ok:false})});
 assert.equal(unavailable.ok,false);assert.equal(unavailable.blocked,true,'report failure cannot erase requested block');
 rows.set('account_closures/t',{closingAt:99});
 assert.equal((await report('t')).reported,true,'closing account can still report a safety concern');
 assert.equal((await report('t',{block:true,blockOnly:true})).blocked,false);
 rows.delete('account_closures/t');
 rows.set('messages/spoof',{rideId:'r',tripNo:'AR-R',from:'operator',travelerUid:'t',operatorId:'outsider',guardianUid:'g'});
 assert.equal((await reportTravelMessage({db,reporter:'t',messageId:'spoof',block:true,blockOnly:true,fileTicket})).status,403,'unverified legacy role cannot be blocked');
 rows.delete('users/o');const after=await report('t',{block:true,blockOnly:true});assert.equal(after.blocked,false);
 console.log('PASS multilingual focused filter, authorized report, no message export, idempotent participant block, shared chat only');
})().catch(e=>{console.error(e);process.exitCode=1;});
