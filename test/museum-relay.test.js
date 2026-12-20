"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http");
const {mountMuseumStudio}=require("../museum-relay");
const token="a".repeat(64),secret="b".repeat(64);
const auth={Authorization:"Bearer "+token},bridge={Authorization:"Bearer "+secret};
async function host(t,env){
 let middleware;const enabled=mountMuseumStudio({use(fn){middleware=fn}},env);
 const server=http.createServer((req,res)=>middleware(req,res,()=>{res.end("original dashboard")}));
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 t.after(()=>{server.closeAllConnections();server.close()});
 return {url:"http://127.0.0.1:"+server.address().port,enabled};
}
test("unconfigured museum is hidden and unrelated routes remain unchanged",async t=>{
 const {url,enabled}=await host(t,{});
 assert.equal(enabled,false);
 assert.equal((await fetch(url+"/museum")).status,404);
 assert.equal((await fetch(url+"/museum/api/state",{headers:auth})).status,404);
 assert.equal(await(await fetch(url+"/")).text(),"original dashboard");
 assert.equal(await(await fetch(url+"/api/servers")).text(),"original dashboard");
});
test("configured studio requires distinct credentials and routes only /museum",async t=>{
 const {url,enabled}=await host(t,{STUDIO_TOKEN:token,RELAY_SECRET:secret});
 assert.equal(enabled,true);
 const html=await(await fetch(url+"/museum")).text();
 assert.match(html,/\/museum\/studio\.js/);
 const js=await(await fetch(url+"/museum/studio.js")).text();assert.match(js,/fetch\('\/museum'\+path/);
 assert.equal((await fetch(url+"/museum/api/state")).status,401);
 assert.equal((await fetch(url+"/museum/api/state",{headers:bridge})).status,401);
 assert.equal((await fetch(url+"/museum/bridge/poll",{headers:auth})).status,401);
 assert.equal((await fetch(url+"/museum/api/state",{headers:auth})).status,503);
 assert.equal(await(await fetch(url+"/api/state")).text(),"original dashboard");
});
test("authenticated outbound bridge relays exact paths, query, uploads, Apply and binary replies",async t=>{
 const {url}=await host(t,{STUDIO_TOKEN:token,RELAY_SECRET:secret});
 async function exchange(endpoint,options,response,mime="application/json; charset=utf-8"){
  const poll=fetch(url+"/museum/bridge/poll",{headers:bridge}).then(r=>r.json());
  // Wait for the listener to register without coupling to implementation internals.
  await new Promise(r=>setTimeout(r,20));
  const browser=fetch(url+"/museum"+endpoint,{...options,headers:auth});
  const job=await poll;
  const [route,query=""]=endpoint.split("?");
  assert.equal(job.path,route);assert.equal(job.query,query);
  assert.equal(job.method,options.method||"GET");
  assert.deepEqual(Buffer.from(job.body,"base64"),Buffer.from(options.body||""));
  const reply=await fetch(url+"/museum/bridge/reply",{method:"POST",headers:{...bridge,"Content-Type":"application/json"},body:JSON.stringify({id:job.id,status:200,mime,body:Buffer.from(response).toString("base64")})});
  assert.equal(reply.status,200);
  const r=await browser;assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"no-store");assert.deepEqual(Buffer.from(await r.arrayBuffer()),Buffer.from(response));
 }
 await exchange("/api/state",{},"{\"scanned\":true}");
 await exchange("/api/geometry?floor=F1",{},"{\"runs\":[]}");
 await exchange("/api/upload?name=test.png",{method:"POST",body:Buffer.from([0,137,80,78,71])},"{\"name\":\"test.png\"}");
 await exchange("/api/photo?name=test.png",{},Buffer.from([137,80,78,71]),"image/png");
 await exchange("/api/apply",{method:"POST",body:'{"scanId":"test","changes":{"F1-P01":"test.png"}}'},'{"results":[{"id":"F1-P01","status":"ok"}]}');
});
