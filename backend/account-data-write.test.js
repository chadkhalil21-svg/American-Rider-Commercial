'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {recordWaitlistInterest}=require('./account-data-write');
(async()=>{
 const rows=new Map([['users/u',{name:'Example'}],['waitlist/other',{role:'operator'}]]);
 const ref=(collection,id)=>({key:collection+'/'+id});
 const db={collection(name){return {doc(id){return ref(name,id)}}},
  async runTransaction(fn){
   const pending=[];const result=await fn({
    get:async r=>({exists:rows.has(r.key),data:()=>rows.get(r.key)}),
    set:(r,v,o)=>pending.push(()=>rows.set(r.key,o?.merge?{...rows.get(r.key),...v}:v))
   });for(const w of pending)w();return result;
  }};
 const record=()=>recordWaitlistInterest({db,uid:'u',role:'traveler',marketId:null,coarseArea:'coarse',now:1000});
 assert.deepEqual(await record(),{ok:true});
 assert.equal(rows.get('waitlist/u').coarseArea,'coarse');
 rows.set('account_closures/u',{closingAt:1});rows.delete('waitlist/u');
 assert.equal((await record()).code,'account_closing');assert.equal(rows.has('waitlist/u'),false);
 rows.delete('users/u');rows.delete('account_closures/u');
 assert.equal((await record()).code,'account_unavailable');assert.equal(rows.has('waitlist/u'),false);
 assert.deepEqual(rows.get('waitlist/other'),{role:'operator'});
 const src=fs.readFileSync(require.resolve('./server'),'utf8');
 const route=src.slice(src.indexOf("app.post('/waitlist'"),src.indexOf('async function issueInsuranceConfirmationRequest'));
 assert.match(route,/requireAuth, LIMITS.waitlist, requireFreshAuth/);
 assert.match(route,/await recordWaitlistInterest\(/);
 assert.doesNotMatch(route,/collection\('waitlist'\)/);
 console.log('PASS waitlist optional data is transactionally fenced and not recreated after deletion');
})().catch(e=>{console.error(e);process.exitCode=1;});
