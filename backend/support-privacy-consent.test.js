'use strict';
// Exercise both production resolvers with a configured synthetic provider. No network.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
let calls=0;
class FakeAI {
  constructor(){this.messages={create:async()=>{calls++;return {content:[{type:'tool_use',input:{action:'explain',message:'synthetic',reason:'synthetic'}}]};}};}
}
function load(name, imports) {
  const mod={exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,name),'utf8'),{
    module:mod, require:spec=>{if(!(spec in imports))throw Error('Unexpected import '+spec);return imports[spec];},
  },{filename:name});
  return mod.exports;
}
const env={readKey:()=> 'synthetic-configured-key'};
const support=load('support.js',{'@anthropic-ai/sdk':FakeAI,'./env':env});
const operator=load('operatorsupport.js',{'@anthropic-ai/sdk':FakeAI,'./env':env,'./support':support});
(async()=>{
  for(const language of ['en','es','fr','it','de']){
    for(const [description,category] of [['Ordinary fare question','billing'],['A safety concern','safety'],['accident','billing'],['hubo un accidente','billing']]){
      const traveler=await support.resolveIssue({description,trip:{no:'SYNTHETIC'},language,category,consent:true,thirdPartyAiConsent:true});
      const result=await operator.resolveOperatorIssue({description,travel:{no:'SYNTHETIC'},language,consent:true,thirdPartyAiConsent:true});
      assert.equal(traveler.action,'escalate');assert.equal(traveler.forced,true);
      assert.equal(result.action,'escalate');assert.equal(result.forced,true);
    }
  }
  assert.equal(calls,0,'no customer data may reach an external AI without an informed consent flow');
  console.log('PASS: both roles and five languages fail closed even with a configured provider; no provider request');
})().catch(e=>{console.error(e);process.exitCode=1;});
