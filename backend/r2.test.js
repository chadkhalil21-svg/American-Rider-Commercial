/* global Response:readonly */
const assert = require('node:assert/strict');

// Configure before loading the module because env values are intentionally captured at boot.
process.env.R2_ACCOUNT_ID = 'acct123';
process.env.R2_ACCESS_KEY_ID = 'access123';
process.env.R2_SECRET_ACCESS_KEY = 'secret123';
process.env.R2_BUCKET = 'american-rider-private';
delete process.env.AR_R2_STAGE_UPLOADS_V2;
const r2 = require('./r2');

(async () => {
  assert.equal(r2.ready(), true);
  const a = await r2.uploadUrl({ uid: 'user_A', purpose: 'operator-document', kind: 'insurance', contentType: 'image/jpeg', id: 'abc' });
  assert.equal(a.ok, true);
  assert.match(a.key, /^operator-documents\/user_A\/insurance-/);
  assert.equal(r2.owns(a.key, 'user_A', 'operator-document'), true);
  assert.equal(r2.owns(a.key, 'user_B', 'operator-document'), false);
  assert.match(a.url, /^https:\/\/acct123\.r2\.cloudflarestorage\.com\/american-rider-private\//);
  assert.match(a.url, /X-Amz-Expires=300/);
  assert.ok(!a.url.includes('secret123'));

  const pdf = await r2.uploadUrl({ uid: 'user_A', purpose: 'operator-document', kind: 'insurance', contentType: 'application/pdf', id: 'pdf' });
  assert.equal(pdf.ok, true);
  assert.equal(r2.owns(pdf.key, 'user_A', 'operator-document'), true);
  assert.equal(r2.owns(pdf.key, 'user_B', 'operator-document'), false);
  const lostPdf = await r2.uploadUrl({ uid: 'user_A', purpose: 'lost-item', contentType: 'application/pdf', id: 'not-supported' });
  assert.equal(lostPdf.code, 'unsupported_type');

  const lost = await r2.uploadUrl({ uid: 'user_A', purpose: 'lost-item', contentType: 'image/png', id: 'def' });
  assert.equal(lost.ok, true);
  assert.equal(r2.owns(lost.key, 'user_A', 'lost-item'), true);
  assert.equal(r2.owns(lost.key, 'user_A', 'operator-document'), false);

  const bad = await r2.uploadUrl({ uid: 'user_A', purpose: 'lost-item', contentType: 'text/html', id: 'x' });
  assert.deepEqual(bad, { ok: false, code: 'unsupported_type' });
  const read = await r2.readUrl(lost.key);
  assert.match(read, /X-Amz-Signature=/);
  // A client can rewrite its original key while the grant is alive, but it
  // cannot rewrite the server-only digest key used as qualification evidence.
  let uploaded=Buffer.from('original'), writes=[];
  const fetcher=async(url,opts={})=>{
    if(opts.method==='PUT'){writes.push({url,bytes:Buffer.from(opts.body)});return new Response(null,{status:200});}
    return new Response(uploaded,{headers:{'content-type':'image/jpeg'}});
  };
  const first=await r2.sealDocument({uid:'user_A',kind:'insurance',key:a.key,fetcher});
  assert(first.ok);
  assert.match(first.key,/^operator-documents\/user_A\/sealed\/insurance-[a-f0-9]{64}$/);
  assert.equal(r2.owns(first.key,'user_A','operator-document'),true);
  assert.equal(r2.owns(first.key,'user_B','operator-document'),false);
  const again=await r2.sealDocument({uid:'user_A',kind:'insurance',key:a.key,fetcher});
  assert.equal(again.key,first.key);
  uploaded=Buffer.from('replacement');
  const changed=await r2.sealDocument({uid:'user_A',kind:'insurance',key:a.key,fetcher});
  assert(changed.ok);assert.notEqual(changed.key,first.key);
  assert.equal(writes[0].bytes.toString(),'original');
  assert.equal((await r2.sealDocument({uid:'user_A',kind:'insurance',key:first.key,fetcher})).ok,false);
  assert.equal((await r2.sealDocument({uid:'user_B',kind:'insurance',key:a.key,fetcher})).ok,false);
  assert.equal((await r2.sealDocument({uid:'user_A',kind:'license',key:a.key,fetcher})).ok,false);
  const tooLarge=await r2.sealDocument({uid:'user_A',kind:'insurance',key:a.key,
    fetcher:async()=>new Response('x',{headers:{'content-length':String(6*1024*1024)}})});
  assert.equal(tooLarge.code,'document_too_large');
  const streamed=await r2.sealDocument({uid:'user_A',kind:'insurance',key:a.key,
    fetcher:async()=>new Response(Buffer.alloc(5*1024*1024+1))});
  assert.equal(streamed.code,'document_too_large');
  // Reader-compatible first rollout: no new key issuance unless explicitly enabled.
  process.env.AR_R2_STAGE_UPLOADS_V2='1';
  const staged=await r2.uploadUrl({uid:'user_A',purpose:'operator-document',kind:'insurance',contentType:'image/jpeg',id:'v2'});
  assert(staged.ok);
  assert.match(staged.key,/^operator-document-staging-v2\/[a-f0-9]{64}\/insurance-[0-9]+-v2$/);
  assert.equal(r2.owns(staged.key,'user_A','operator-document'),true);
  assert.equal(r2.owns(staged.key,'user_B','operator-document'),false);
  assert.equal(r2.owns(staged.key,'user_A','lost-item'),false);
  assert.equal(r2.owns(staged.key+'/sealed','user_A','operator-document'),false);
  assert.equal(r2.owns(staged.key,'user_A!','operator-document'),false);
  assert.equal(r2.owns('operator-documents//insurance-x','','operator-document'),false);
  const badUid=await r2.uploadUrl({uid:'user_A!',purpose:'operator-document',kind:'insurance',contentType:'image/jpeg',id:'v2'});
  assert.equal(badUid.ok,false,'do not introduce sanitized UID alias into new staging');
  const stagedLost=await r2.uploadUrl({uid:'user_A',purpose:'lost-item',contentType:'image/png',id:'same'});
  assert.match(stagedLost.key,/^lost-items\/user_A\//);
  // Disable issuance (rollback to reader-compatible release); existing V2 uploads still seal.
  delete process.env.AR_R2_STAGE_UPLOADS_V2;
  const back=await r2.uploadUrl({uid:'user_A',purpose:'operator-document',kind:'insurance',contentType:'image/jpeg',id:'legacy'});
  assert.match(back.key,/^operator-documents\/user_A\/insurance-/);
  assert.equal(r2.owns(staged.key,'user_A','operator-document'),true);
  const v2sealed=await r2.sealDocument({uid:'user_A',kind:'insurance',key:staged.key,fetcher});
  assert.equal(v2sealed.ok,true);
  assert.equal(v2sealed.key,changed.key,'same immutable evidence namespace and digest');
  assert.equal((await r2.sealDocument({uid:'user_B',kind:'insurance',key:staged.key,fetcher})).ok,false);
  assert.equal((await r2.sealDocument({uid:'user_A',kind:'license',key:staged.key,fetcher})).ok,false);
  assert.equal((await r2.sealDocument({uid:'user_A',kind:'insurance',key:staged.key+'/sealed',fetcher})).ok,false);
  const server=require('node:fs').readFileSync(require('node:path').join(__dirname,'server.js'),'utf8');
  assert(server.includes('const objectKey = sealed.key;') && server.includes('documentDigest: sealed.digest'));
  console.log('R2 private storage tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
