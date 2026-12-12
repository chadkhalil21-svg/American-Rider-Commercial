'use strict';
const assert=require('node:assert/strict');
const {durableMaintenance,COLLECTION}=require('./durable-maintenance');
const {PERIOD_MS}=require('./sweepcadence');
const store=new Map();
let reads=0;
const db={
  collection(name){
    assert.equal(name,COLLECTION);
    return {doc(id){return {id};}};
  },
  async runTransaction(work){
    const updates=[];
    const tx={
      async get(ref){reads++;return {exists:store.has(ref.id),data:()=>store.get(ref.id)};},
      set(ref,data,{merge}={}){updates.push({ref,data,merge});}
    };
    const outcome=await work(tx);
    for(const u of updates)store.set(u.ref.id,u.merge?{...store.get(u.ref.id),...u.data}:u.data);
    return outcome;
  }
};
(async()=>{
for(let pass=0;pass<2;pass++){
  store.clear();
  reads=0;
  let calls=0;
  const now=Date.UTC(2026,9,18,3,0,0);
  const work=async()=>{calls++;return {ok:true,runs:calls};};
  assert.deepEqual(await durableMaintenance({db,name:'screening',work,now}),{ok:true,runs:1});
  assert.equal((await durableMaintenance({db,name:'screening',work,now:now+60_000})).skipped,'cadence');
  assert.equal(calls,1,'same process does not rerun expensive optional job');
  const skipReads=reads;
  for(let minute=2;minute<360;minute++) {
    assert.equal((await durableMaintenance({db,name:'screening',work,now:now+minute*60_000})).skipped,'cadence');
  }
  assert.equal(reads,skipReads,'358 non-due ticks require zero additional database reads');
  const coldDb={...db};
  assert.equal((await durableMaintenance({db:coldDb,name:'screening',work,now:now+120_000})).skipped,'cadence');
  assert.equal(reads,skipReads+1,'fresh process reads durable state before skipping');
  assert.equal((await durableMaintenance({db,name:'screening',work,now:now+PERIOD_MS.screening})).runs,2);
  assert.equal((await durableMaintenance({db,name:'marketReference',work,now:now+60_000})).runs,3,
    'one maintenance type cannot prevent unrelated work');
  assert.equal((await durableMaintenance({db,name:'marketReference',work,now:now+PERIOD_MS.marketReference-1})).skipped,'cadence');
  assert.equal((await durableMaintenance({db,name:'marketReference',work,now:now+PERIOD_MS.marketReference+60_000})).runs,4);
  // A later instance must not get blocked forever when its wall clock moves back.
  assert.equal((await durableMaintenance({db,name:'screening',work,now:now-60_000})).runs,5);
  const failedAt=now+2*PERIOD_MS.insuranceMonitoring;
  const failure=await durableMaintenance({db,name:'insuranceMonitoring',now:failedAt,
    work:async()=>({ok:false,reason:'synthetic provider outage'})});
  assert.equal(failure.ok,false,'a provider failure is never stamped successful');
  assert.equal((await durableMaintenance({db,name:'insuranceMonitoring',now:failedAt+60_000,
    work})).skipped,'cadence','failed optional work briefly backs off');
  assert.equal((await durableMaintenance({db,name:'insuranceMonitoring',now:failedAt+5*60_000,
    work})).runs,6,'failed optional work retries automatically instead of disappearing for 30 minutes');
  const raisedAt=now+3*PERIOD_MS.screening;
  await assert.rejects(durableMaintenance({db,name:'screening',now:raisedAt,
    work:async()=>{throw Error('synthetic scheduler error');}}),/synthetic scheduler error/);
  assert.equal((await durableMaintenance({db,name:'screening',now:raisedAt+5*60_000,work})).runs,7,
    'exceptions never stamp successful optional work');
  await assert.rejects(durableMaintenance({db:null,name:'screening',work,now}),/Database unavailable/);
  await assert.rejects(durableMaintenance({db,name:'unknown',work,now}),/Invalid/);
}
// Count every cadence transaction read over a full synthetic warm day.
// Includes initial claim, successful completion read and first not-due read.
// Excludes all reads performed inside each maintenance task.
for (const [name, runs] of Object.entries({
  screening:4, insuranceMonitoring:48, marketReference:1,
  familyAgeOut:24, accountDeletion:24
})) {
  store.clear();
  reads=0;
  let executions=0;
  const freshDb={...db};
  const start=Date.UTC(2026,9,19,0,0,0);
  for(let minute=0;minute<1440;minute++) {
    await durableMaintenance({db:freshDb,name,now:start+minute*60_000,
      work:async()=>{executions++;return {ok:true};}});
  }
  assert.equal(executions,runs,name+' unchanged daily execution frequency');
  assert.equal(reads,3*runs,name+' total daily cadence transaction reads');
}
console.log('PASS warm-day five-task read accounting: 303 cadence reads, 101 executions.');
console.log('PASS twice: Cloud Run process replacement cannot reset shared maintenance timing, while unrelated work continues.');
})().catch(e=>{console.error(e);process.exitCode=1;});
