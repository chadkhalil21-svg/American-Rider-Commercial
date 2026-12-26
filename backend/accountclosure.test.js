const assert = require('assert');
const fs = require('fs');
const { closeOperationalAccount } = require('./accountclosure');

function fakeDb({ traveler = [], operator = [], scheduled = [], advance = null, scheduledAfterFence = [], familyRides = [], familyScheduled = [], links = [] } = {}) {
  const operations = [];
  const rows = { rides: { travelerUid: traveler, operatorId: operator, 'party.guardianUid':familyRides }, scheduled_rides: { travelerUid: scheduled, 'party.teenUid':familyScheduled }, family_links:{guardianUid:links} };
  const refs = (names,field) => names.map((name) => {
    const data={status:name.split(':')[0],...(field==='travelerUid'?{travelerUid:'u'}:
      field==='party.teenUid'?{travelerUid:'other',party:{teen:true,teenUid:'u',guardianUid:'other'}}:
      field==='guardianUid'?{guardianUid:'u',teenUid:'other'}:{})};
    const ref={id:name,delete:async()=>{operations.push(['delete',name]);},
      update:async(v)=>{operations.push(['update',name,v]);},
      get:async()=>({exists:true,data:()=>({...data,status:advance===name?'dispatching':data.status})})};
    return {ref,data:()=>data};
  });
  return {
    operations,
    async runTransaction(fn) {const writes=[];const result=await fn({get:(r)=>r.get(),
      set:(r,v,o)=>writes.push(()=>r.set(v,o)),delete:(r)=>writes.push(()=>r.delete()),update:(r,v)=>writes.push(()=>r.update(v))});
      for(const w of writes)await w();return result;},
    collection(name) {
      return {
        where(field) { return { get: async () => ({ docs: refs([...(rows[name]?.[field] || []), ...(name==='scheduled_rides' && field==='travelerUid' && operations.some(x=>x[0]==='set'&&x[1]==='account_closures/u')?scheduledAfterFence:[])],field) }) }; },
        doc(id) { return {
          get: async () => ({ exists: true, data: () => ({}) }),
          set: async (value, options) => { operations.push(['set', `${name}/${id}`, value, options]); },
          delete: async () => { operations.push(['delete', `${name}/${id}`]); },
        }; },
      };
    },
  };
}

(async () => {
  assert.deepStrictEqual(await closeOperationalAccount({ db: null, uid: 'u' }), { ok: false, code: 'database_unavailable' });

  const blocked = fakeDb({ traveler: ['accepted:T-1'], scheduled: ['future:S-1'] });
  assert.deepStrictEqual(await closeOperationalAccount({ db: blocked, uid: 'u' }), { ok: false, code: 'active_travel' });
  assert.deepStrictEqual(blocked.operations, [], 'an active Travel must leave scheduled and fleet state unchanged');

  const awaiting=fakeDb({traveler:['awaiting_assignment:T-3']});
  assert.deepStrictEqual(await closeOperationalAccount({db:awaiting,uid:'u'}),{ok:false,code:'active_travel'});
  const charging=fakeDb({scheduled:['dispatching:S-4']});
  assert.deepStrictEqual(await closeOperationalAccount({db:charging,uid:'u'}),{ok:false,code:'active_travel'});
  const advanced=fakeDb({scheduled:['reserved:S-5'],advance:'reserved:S-5'});
  assert.deepStrictEqual(await closeOperationalAccount({db:advanced,uid:'u'}),{ok:false,code:'active_travel'});
  assert.ok(advanced.operations.some((x)=>x[0]==='set'&&x[1]==='account_closures/u'), 'the server-owned account fence blocks new bookings');
  assert.equal(advanced.operations.filter((x)=>x[0]==='delete').length,0,'a racing scheduler claim cannot be erased');
  const racedReservation = fakeDb({scheduledAfterFence:['reserved:S-new']});
  assert.deepStrictEqual(await closeOperationalAccount({db:racedReservation,uid:'u'}),{ok:true,cancelledScheduled:1});
  assert.ok(racedReservation.operations.some(x=>x[0]==='delete'&&x[1]==='reserved:S-new'));
  const racedCharge = fakeDb({scheduledAfterFence:['dispatching:S-new']});
  assert.deepStrictEqual(await closeOperationalAccount({db:racedCharge,uid:'u'}),{ok:false,code:'active_travel'});
  assert.equal(racedCharge.operations.filter(x=>x[0]==='delete').length,0);
  const familyActive=fakeDb({familyRides:['accepted:T-family']});
  assert.deepStrictEqual(await closeOperationalAccount({db:familyActive,uid:'u'}),{ok:false,code:'active_travel'});
  assert.equal(familyActive.operations.length,0,'active Family Travel blocks both account closures');
  const familyReservation=fakeDb({familyScheduled:['reserved:S-family'],links:['active:F-family']});
  assert.deepStrictEqual(await closeOperationalAccount({db:familyReservation,uid:'u',now:123}),{ok:true,cancelledScheduled:1});
  assert.ok(familyReservation.operations.some(x=>x[0]==='update'&&x[1]==='reserved:S-family'&&x[2].status==='cancelled'));
  assert.ok(familyReservation.operations.some(x=>x[0]==='update'&&x[1]==='active:F-family'&&x[2].accountClosedAt===123));
  assert.ok(!familyReservation.operations.some(x=>x[0]==='delete'&&x[1]==='reserved:S-family'),'preserve other booker reservation history');
  const db = fakeDb({ traveler: ['completed:T-1'], operator: ['cancelled:T-2'], scheduled: ['reserved:S-1', 'reserved:S-2'] });
  assert.deepStrictEqual(await closeOperationalAccount({ db, uid: 'u', now: 123 }), { ok: true, cancelledScheduled: 2 });
  assert.deepStrictEqual(db.operations, [
    ['set', 'account_closures/u', { closingAt: 123, state: 'closing', nextCheckAt: 60123 }, { merge: true }],
    ['set', 'operators/u', { available: false, offlineAt: 123, lat: null, lng: null }, { merge: true }],
    ['delete', 'reserved:S-1'],
    ['delete', 'reserved:S-2'],
    ['delete', 'waitlist/u'],
  ]);
  const server = fs.readFileSync(require.resolve('./server'), 'utf8');
  assert.match(server, /app\.post\('\/account\/close', requireAuth,/);
  const scheduled=server.slice(server.indexOf("app.post('/travel/schedule'"),server.indexOf('// --- Who can bring a lost item back.'));
  assert.match(scheduled,/tx\.get\(db\.collection\('account_closures'\)/);
  assert.match(scheduled,/tx\.create\(ref,record\)/);
  const client = fs.readFileSync(require.resolve('../src/backend/account.ts'), 'utf8');
  assert.match(client, /Authorization: `Bearer \$\{token\}`/);
  const rules=fs.readFileSync(require.resolve('../firestore.rules'),'utf8');
  assert.match(rules,/match \/account_closures\/\{uid\} \{\s*allow read, write: if false;/);
  console.log('PASS  account closure blocks during active Travel');
  console.log('PASS  account closure cancels scheduled Travel and removes the Operator from service');
  console.log('PASS  account closure requires a Firebase identity at both ends');
})().catch((e) => { console.error(e); process.exit(1); });
