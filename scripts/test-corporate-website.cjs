"use strict";
// Source-only corporate website acceptance. No cloud deploy, payments or live mail.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const repo = path.resolve(__dirname,"..");
execFileSync(process.execPath,[path.join(__dirname,"build-corporate-website.cjs")],{stdio:"inherit"});
const root = path.join(repo,"dist-corporate");
const page = (p="") => fs.readFileSync(path.join(root,p,"index.html"),"utf8");
const pages=["","travel","operate","safety","company","support","recruitment","smart-travel","join","terms","privacy","account-deletion"];
for (const route of pages) {
  const html=page(route);
  assert.match(html,/<!doctype html>/i,route+" HTML");
  assert.match(html,/<main id="main">/,route+" semantic main");
  assert.match(html,/<h1\b/,route+" heading");
  assert.match(html,/<title>/,route+" document title");
  assert.match(html,/americanrider\.tech/,route+" canonical domain");
  assert.doesNotMatch(html,/https:\/\/americanrider\.app/,route+" must not publish old .app website domain");
  assert.match(html,/href="\/assets\/site.css"/,route+" shared CSS");
}
const home=page();
const googleVerification='<meta name="google-site-verification" content="wODHNsxzu8PoK8tKbcJTkz5IT5dvhEUizDGFegji5x0" />';
assert.ok(home.split("</head>")[0].includes(googleVerification),"Exact Google ownership verification tag in homepage head");
assert.equal(home.split(googleVerification).length,2,"One verification tag on the homepage");
for(const route of [...pages.filter(Boolean),"about","download","founder","recruiters/portal","recruitment/accept","terms/es","privacy/fr"]){
  assert.ok(!page(route).includes('name="google-site-verification"'),"Verification tag belongs only on canonical homepage");
}

const expectedIcon=fs.readFileSync(path.join(repo,"assets","icon.png"));
const favicon=fs.readFileSync(path.join(root,"favicon.png"));
assert.deepEqual(favicon,expectedIcon,"Website icon must match the unmodified app emblem");
assert.equal(favicon.readUInt32BE(16),favicon.readUInt32BE(20),"Square favicon");
assert.ok(favicon.readUInt32BE(16)>=48,"Favicon large enough for search");
assert.match(home,/<link rel="icon" href="\/favicon\.png" type="image\/png">/);
const data=JSON.parse(home.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
assert.equal(data["@type"],"WebSite");
assert.equal(data.name,"American Rider");
assert.equal(data.url,"https://americanrider.tech/");
assert.equal(data.publisher.logo,"https://americanrider.tech/favicon.png");
assert.deepEqual(data.publisher.sameAs,["https://www.linkedin.com/company/americanrider-tech/"]);
assert.ok(!page("company").includes('application/ld+json'),"WebSite data belongs on the canonical homepage");
assert.match(fs.readFileSync(path.join(root,"robots.txt"),"utf8"),/^Sitemap: https:\/\/americanrider\.tech\/sitemap\.xml$/m);
const sitemap=fs.readFileSync(path.join(root,"sitemap.xml"),"utf8");
for(const route of ["founder","recruiters/portal","recruitment/accept"]){
  assert.match(page(route),/noindex,nofollow/);
  assert.ok(!sitemap.includes("https://americanrider.tech/"+route+"/"),"Private routes must remain unlisted");
}

assert.match(home,/American<br>Rider/);
assert.doesNotMatch(home,/SAFE\.<\/span><span>RELIABLE\.<\/span><span>AMERICAN\./);
assert.doesNotMatch(home,/99%|Traveler Total|One confirmed Total/,"pricing details should not lead the homepage");
assert.match(home,/A transportation company connecting Travelers with qualified independent Operators/i);
assert.doesNotMatch(home,/Book now|Book a ride now|Reserve now/i,"no fictitious booking");
const recruiter=page("recruitment");
assert.match(recruiter,/Contact Recruitment Relations/);
assert.match(recruiter,/mailto:relations@americanrider\.tech\?subject=Independent%20recruiter%20inquiry/);
assert.match(recruiter,/accepting inquiries from prospective independent Recruiters now/i);
assert.match(recruiter,/a verified Recruiter may earn \$0\.15 per qualifying paid and settled Travel/i);
assert.match(recruiter,/An inquiry alone does not establish compensation/i);
assert.equal((recruiter.match(/href="\/recruiters\/portal\/"/g)||[]).length,1,'one professional Recruiter sign-in CTA');
assert.doesNotMatch(recruiter,/Friday payouts|Apply now|Join today/i);
const join=page("join");
assert.match(join,/join-referral-code/);
assert.match(join,/role==="operator"/);
assert.match(join,/Invited to Travel/);
assert.match(join,/history\.replaceState/,'strip invitation parameters from visible browser history');
assert.match(join,/After installing the app/);
assert.match(join,/An install does not automatically establish a referral/);
assert.match(join,/independent recruiter may receive compensation/);
assert.doesNotMatch(join,/apps\.apple\.com|play\.google\.com/,
  'do not advertise unverified app store listings as functioning');
const support=page("support");
for(const address of ["support@americanrider.tech","relations@americanrider.tech","insurance@americanrider.tech"]) assert.ok(support.includes(address));
const operator=page("operate");
assert.match(operator,/99%/);
assert.match(operator,/starts at \$2\.50/);
for(const lang of ["es","fr","it","de"]){
 for(const doc of ["terms","privacy"]){
   const html=page(doc+"/"+lang);
   assert.match(html,new RegExp('<html lang="'+lang+'">'));
   assert.doesNotMatch(html,/americanrider\.app/);
 }
}
for(const p of ["favicon.svg","assets/site.css","sitemap.xml","robots.txt"]) assert.ok(fs.existsSync(path.join(root,p)),p+" exists");
const css=fs.readFileSync(path.join(root,"assets/site.css"),"utf8");
assert.match(css,/@media\(max-width:700px\)/);
assert.match(css,/focus-visible/);
assert.match(css,/prefers-reduced-motion/);
assert.match(css,/\.heritage-hero/);
assert.match(css,/clamp\(58px,18vw,105px\)/,"small mobile headings must fit");
assert.ok(!fs.existsSync(path.join(root,".env")),"no server secrets in site");
// Native Universal Links require a valid HTTPS association and a JSON MIME type. 
const hosting=JSON.parse(fs.readFileSync(path.join(repo,"firebase.json"),"utf8")).hosting;
const appleHeaders=hosting.headers.find(h=>h.source==="/.well-known/apple-app-site-association")?.headers||[];
assert.ok(appleHeaders.some(h=>h.key.toLowerCase()==="content-type"&&h.value.startsWith("application/json")),
  "AASA must be served as JSON by Firebase Hosting");
const aasa=JSON.parse(fs.readFileSync(path.join(root,".well-known","apple-app-site-association"),"utf8"));
assert.ok(aasa.applinks.details.some(d=>d.appIDs?.includes("6Z24V6YD4A.com.americanrider.app")),
  "AASA must match actual American Rider Apple Team and bundle identifier");
console.log("PASS: corporate website, recruitment, accessible CSS, local legal pages, and domain truth");
