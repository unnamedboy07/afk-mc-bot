"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createFullBackup}=require("../full-backup");
const {drive}=require("../backup");
const env={FULL_BACKUP_ENABLED:"true",FULL_BACKUP_TOKEN:"a".repeat(64),BACKUP_ENABLED:"false",BACKUP_SOURCE_MODE:"direct",BACKUP_JOB_ID:"konoha-smp",GOOGLE_CLIENT_ID:"test",GOOGLE_CLIENT_SECRET:"test",GOOGLE_REFRESH_TOKEN:"test"};
test("direct full backup requires owner token, confirmation, fresh plugin and single flight",async()=>{
  let now=1800000000000,marker={id:"private",appProperties:{updatedAt:String(now),result:"",phase:"WAITING",fullMode:"root-archive-v1"}},requests=0;
  const service=createFullBackup(env,{now:()=>now,drive:cfg=>{assert.equal(cfg.job,"full-konoha-smp");return {fullDirectStatus:async()=>marker,requestFullDirect:async(id,stamp)=>{assert.equal(id,"private");requests++;marker.appProperties.request=stamp}}}});
  assert.equal(service.configured,true);
  assert.equal(service.authorized("Bearer wrong"),false);
  assert.equal(service.authorized("Bearer "+env.FULL_BACKUP_TOKEN),true);
  assert.equal((await service.start(false)).accepted,false);
  delete marker.appProperties.fullMode;
  assert.equal((await service.start(true)).accepted,false);
  marker.appProperties.fullMode="root-archive-v1";
  assert.equal((await service.start(true)).accepted,true);
  assert.equal((await service.start(true)).accepted,false);
  assert.equal(requests,1);
  assert.equal((await service.status()).running,true);
  now+=20000;marker.appProperties={...marker.appProperties,seen:marker.appProperties.request,updatedAt:String(now),result:"SUCCESS",fileName:"full.zip",total:"42",folderId:"private-folder"};
  const done=await service.status();assert.equal(done.last.ok,true);assert.equal(done.last.size,42);
  now+=200000;assert.equal((await service.start(true)).accepted,false);
  assert.equal(createFullBackup({...env,BACKUP_ENABLED:"true"}).configured,false);
  assert.equal(createFullBackup({...env,FULL_BACKUP_TOKEN:"short"}).configured,false);
});
test("private Drive validation rejects shared and non-owner destinations",async()=>{
  const real=global.fetch;
  let permissions=[{type:"user",role:"owner"}],ownedByMe=true;
  global.fetch=async(url)=>new Response(JSON.stringify(String(url).includes("oauth2.googleapis.com")?{access_token:"test",expires_in:3600}:String(url).includes("/permissions?")?{permissions}:{id:"folder",ownedByMe,trashed:false}),{status:200,headers:{"Content-Type":"application/json"}});
  try{
    const d=drive({job:"full-konoha-smp",clientId:"a",clientSecret:"b",refreshToken:"c"});
    await d.assertPrivate("folder");
    permissions.push({type:"anyone",role:"reader"});
    await assert.rejects(d.assertPrivate("folder"),/shared/);
    permissions=[{type:"user",role:"owner"}];ownedByMe=false;
    await assert.rejects(d.assertPrivate("folder"),/owned/);
  }finally{global.fetch=real;}
});
