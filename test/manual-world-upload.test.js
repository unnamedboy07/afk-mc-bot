const assert=require("node:assert/strict");
const {createManualWorldUpload,CHUNK}=require("../manual-world-upload");
const env={FULL_BACKUP_TOKEN:"x".repeat(32),GOOGLE_CLIENT_ID:"x",GOOGLE_CLIENT_SECRET:"x",GOOGLE_REFRESH_TOKEN:"x"};
const data=Buffer.alloc(CHUNK*2+22);
data.writeUInt32LE(0x04034b50);data.writeUInt32LE(0x06054b50,data.length-22);
const received=[],published=[];
const svc=createManualWorldUpload(env,{drive:cfg=>{assert(cfg.privateFull);return {privateFolder:async()=>"mock",publishManualWorldFiles:async(id)=>{published.push(id);},upload:async(stream,folder,progress,started,source)=>{for await(const chunk of stream){received.push(chunk);progress.update({uploadedBytes:received.reduce((n,x)=>n+x.length,0)});}return {id:"ok",size:source.size};}};}});
const sleep=()=>new Promise(r=>setTimeout(r,10));
(async()=>{
assert.equal(svc.authorized("Bearer wrong"),false);
assert.equal(svc.authorized("Bearer "+env.FULL_BACKUP_TOKEN),true);
let s=svc.start("world.zip",data.length),id=s.upload.id;
assert.throws(()=>svc.start("world.zip",data.length));
assert.equal(svc.reserve(id,1,CHUNK),null);
for(let offset=0;offset<data.length;){let chunk=data.subarray(offset,offset+CHUNK), session;while(!(session=svc.reserve(id,offset,chunk.length)))await sleep();svc.accept(session,chunk);session.parsing=false;offset+=chunk.length;}
for(let n=0;n<100&&svc.status().upload.state==="running";n++)await sleep();
assert.equal(svc.status().upload.state,"complete");assert.deepEqual(Buffer.concat(received),data);assert.deepEqual(published,["ok"]);
s=svc.start("bad.zip",22);let sess=svc.reserve(s.upload.id,0,22);svc.accept(sess,Buffer.alloc(22));sess.parsing=false;
for(let n=0;n<100&&svc.status().upload.state==="running";n++)await sleep();
assert.equal(svc.status().upload.state,"failed");
s=svc.start("cancel.zip",data.length);svc.cancel(s.upload.id);
for(let n=0;n<100&&svc.status().upload.state==="running";n++)await sleep();
assert.equal(svc.status().upload.state,"failed");
console.log("PASS: private authentication, chunk ordering, busy lock, 8 MiB+ transfer, invalid ZIP and cancellation.");
})().catch(e=>{console.error(e);process.exitCode=1;});
