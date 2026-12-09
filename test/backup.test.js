"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {getConfig,oldBackups,createBackupService}=require("../backup");
const env={BACKUP_ENABLED:"true",SFTP_HOST:"example.com",SFTP_USERNAME:"user",SFTP_PASSWORD:"secret",SFTP_HOST_FINGERPRINT:"A".repeat(43),BACKUP_WORLD_PATHS:"/world,/world_nether,/world_the_end",GOOGLE_CLIENT_ID:"client",GOOGLE_CLIENT_SECRET:"secret",GOOGLE_REFRESH_TOKEN:"refresh"};
test("disabled service needs no credentials",()=>{assert.equal(getConfig({}),null);assert.equal(createBackupService({}).status().enabled,false);});
test("six copies by default; five configurable",()=>{assert.equal(getConfig(env).keep,6);assert.equal(getConfig({...env,BACKUP_KEEP:"5"}).keep,5);});
test("invalid source and missing credentials fail closed",()=>{assert.throws(()=>getConfig({...env,BACKUP_WORLD_PATHS:"/"}));assert.throws(()=>getConfig({...env,SFTP_PASSWORD:""}));});
test("retain newest six independent of order",()=>{const files=Array.from({length:8},(_,i)=>({id:String(i),createdTime:new Date(i*10800000).toISOString()}));assert.deepEqual(oldBackups(files.reverse(),6).map(f=>f.id),["1","0"]);});

const {progressSnapshot,entryHeaders,padTar,drive}=require("../backup");
const {createHash}=require("node:crypto");
const {spawnSync}=require("node:child_process");
test("progress exposes source ETA and does not invent an unknown compressed size",()=>{
  const p={startedAt:0,transferStartedAt:1000,sourceBytes:500,sourceTotalBytes:1000,uploadedBytes:100,uploadTotalBytes:null};
  const x=progressSnapshot(p,6000);
  assert.equal(x.sourcePercent,50);assert.equal(x.sourceRemainingBytes,500);
  assert.equal(x.sourceSpeedBytesPerSecond,100);assert.equal(x.sourceEtaSeconds,5);
  assert.equal(x.uploadSpeedBytesPerSecond,20);assert.equal(x.uploadPercent,null);assert.equal(x.uploadRemainingBytes,null);assert.equal(x.uploadEtaSeconds,null);
  const y=progressSnapshot({...p,uploadTotalBytes:200},6000);
  assert.equal(y.uploadPercent,50);assert.equal(y.uploadEtaSeconds,5);
});
test("tar entries preserve spaces, Unicode, long names and file content",()=>{
  const names=["./world 2/level.dat","./world 2/"+ "a".repeat(110)+"/世界.dat"];
  const body=Buffer.from("sample world file");
  const archive=Buffer.concat([
    ...entryHeaders("./world 2/",0,100,"5",1),
    ...entryHeaders(names[0],body.length,100,"0",2),body,padTar(body.length),
    ...entryHeaders(names[1],body.length,100,"0",3),body,padTar(body.length),Buffer.alloc(1024)
  ]);
  const result=spawnSync("tar",["-tf","-"],{input:archive,encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  assert.ok(result.stdout.includes(names[0]));assert.ok(result.stdout.includes(names[1]));
  const extract=spawnSync("tar",["-xOf","-",names[1]],{input:archive});
  assert.equal(extract.status,0,extract.stderr?.toString());assert.deepEqual(extract.stdout,body);
});
test("stream upload uses unknown size for intermediate chunks and exact size for final aligned chunk",async t=>{
  const chunk=8*1024*1024;
  const one=Buffer.alloc(chunk,0x61),two=Buffer.alloc(chunk,0x62);
  const hash=createHash("md5").update(one).update(two).digest("hex");
  const size=2*chunk,ranges=[],updates=[];
  const session="https://www.googleapis.com/upload/session";
  let verified=false;
  const startedAt=new Date(Date.now()-3600000).toISOString();
  const metadata={id:"archive",size:String(size),md5Checksum:hash,createdTime:"2026-12-09T00:00:00Z"};
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    if(url==="https://oauth2.googleapis.com/token")return Response.json({access_token:"fake",expires_in:3600});
    if(url.includes("uploadType=resumable")){
      assert.equal(opts.headers["X-Upload-Content-Length"],undefined);
      const props=JSON.parse(opts.body).appProperties;
      assert.equal(props.backupStartedAt,startedAt);
      assert.ok(Date.parse(props.backupUploadStartedAt)>=Date.parse(startedAt));
      return new Response(null,{status:200,headers:{location:session}});
    }
    if(url===session){
      const range=opts.headers["Content-Range"];ranges.push(range);
      if(ranges.length===1){
        assert.equal(opts.body.length,chunk);
        return new Response(null,{status:308,headers:{range:"bytes=0-"+(chunk-1)}});
      }
      assert.equal(opts.body.length,chunk);
      return Response.json(metadata);
    }
    if(opts.method==="PATCH"){
      const props=JSON.parse(opts.body).appProperties;
      assert.equal(props.backupVerified,"yes");
      assert.equal(props.backupStartedAt,startedAt);
      assert.ok(Date.parse(props.backupCompletedAt)>=Date.parse(props.backupUploadStartedAt));verified=true;
      return Response.json(metadata);
    }
    throw Error("Unexpected mocked URL");
  });
  async function* source(){yield one;yield two;}
  const result=await drive(getConfig(env)).upload(source(),"folder",{update(p){updates.push(p);}},startedAt);
  assert.deepEqual(ranges,["bytes 0-"+(chunk-1)+"/*","bytes "+chunk+"-"+(size-1)+"/"+size]);
  assert.equal(result.id,"archive");assert.equal(verified,true);
  assert.ok(updates.some(p=>p.uploadedBytes===size));assert.ok(updates.some(p=>p.uploadTotalBytes===size));
});

test("ZIP source mode uses a single explicit directory and preserves old world defaults",()=>{
  assert.equal(getConfig(env).mode,"world");
  const cfg=getConfig({...env,BACKUP_SOURCE_MODE:"zip",BACKUP_ARCHIVE_DIR:"/backups/world 2"});
  assert.equal(cfg.mode,"zip");assert.deepEqual(cfg.roots,["/backups/world 2"]);
  assert.throws(()=>getConfig({...env,BACKUP_SOURCE_MODE:"zip"}));
  assert.throws(()=>getConfig({...env,BACKUP_SOURCE_MODE:"zip",BACKUP_ARCHIVE_DIR:"/"}));
});
test("ZIP completion guard rejects missing, partial and invalid end records",()=>{
  const {completeZipTail}=require("../backup");
  const tail=Buffer.alloc(122);
  const i=100;
  tail.writeUInt32LE(0x06054b50,i);
  tail.writeUInt16LE(1,i+8);tail.writeUInt16LE(1,i+10);
  tail.writeUInt32LE(60,i+12);tail.writeUInt32LE(40,i+16);
  assert.equal(completeZipTail(tail,122),true);
  assert.equal(completeZipTail(tail.subarray(0,121),121),false);
  assert.equal(completeZipTail(tail,123),false);
  tail.writeUInt32LE(0xffffffff,i+16);
  assert.equal(completeZipTail(tail,122),false);
});
test("ZIP upload uses known byte length, preserves archive bytes and records source identity",async t=>{
  const chunk=8*1024*1024, data=Buffer.alloc(chunk+17,0x62);
  const hash=createHash("md5").update(data).digest("hex"),ranges=[];
  const source={name:"Backup-world-2026-12-9--22-37.zip",size:data.length,key:"a".repeat(64),modifiedAt:"2026-12-09T17:09:00Z"};
  const meta={id:"zipfile",size:String(data.length),md5Checksum:hash};
  const session="https://www.googleapis.com/upload/zip-session";
  let verified=false;
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    if(url==="https://oauth2.googleapis.com/token")return Response.json({access_token:"fake",expires_in:3600});
    if(url.includes("uploadType=resumable")){
      assert.equal(opts.headers["X-Upload-Content-Type"],"application/zip");
      assert.equal(opts.headers["X-Upload-Content-Length"],String(data.length));
      const body=JSON.parse(opts.body);
      assert.equal(body.mimeType,"application/zip");assert.ok(body.name.endsWith(".zip"));
      assert.equal(body.appProperties.sourceArchiveKey,source.key);
      return new Response(null,{status:200,headers:{location:session}});
    }
    if(url===session){
      ranges.push(opts.headers["Content-Range"]);
      if(ranges.length===1){assert.deepEqual(opts.body,data.subarray(0,chunk));return new Response(null,{status:308,headers:{range:"bytes=0-"+(chunk-1)}});}
      assert.deepEqual(opts.body,data.subarray(chunk));return Response.json(meta);
    }
    if(opts.method==="PATCH"){
      const props=JSON.parse(opts.body).appProperties;
      assert.equal(props.backupFormat,"zip-v1");assert.equal(props.backupVerified,"yes");
      assert.equal(props.sourceArchiveKey,source.key);verified=true;return Response.json(meta);
    }
    throw Error("Unexpected mocked URL");
  });
  async function* stream(){yield data;}
  await drive(getConfig(env)).upload(stream(),"folder",{update(){}},new Date().toISOString(),source);
  assert.deepEqual(ranges,["bytes 0-"+(chunk-1)+"/"+data.length,"bytes "+chunk+"-"+(data.length-1)+"/"+data.length]);assert.equal(verified,true);
});
