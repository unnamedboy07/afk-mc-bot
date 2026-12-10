"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createFullBackup}=require("../full-backup");
const {drive}=require("../backup");
const env={FULL_BACKUP_ENABLED:"true",FULL_BACKUP_TOKEN:"a".repeat(64),BACKUP_ENABLED:"false",BACKUP_JOB_ID:"konoha-smp",SFTP_HOST:"example.invalid",SFTP_USERNAME:"user",SFTP_PASSWORD:"test",SFTP_HOST_FINGERPRINT:"A".repeat(43),GOOGLE_CLIENT_ID:"test",GOOGLE_CLIENT_SECRET:"test",GOOGLE_REFRESH_TOKEN:"test"};
test("full backup requires separate token, stopped server and single flight",async()=>{
  let release;const hold=new Promise(r=>release=r);
  const service=createFullBackup(env,{drive:cfg=>{assert.equal(cfg.job,"full-konoha-smp");assert.equal(cfg.privateFull,true);return {privateFolder:async()=>"private-folder",upload:async()=>{await hold;return {name:"full.tar.gz",size:"42"}}}},streamWorld:async(cfg,p,consume)=>{assert.deepEqual(cfg.roots,["/"]);return consume(null)}});
  assert.equal(service.configured,true);
  assert.equal(service.authorized("Bearer wrong"),false);
  assert.equal(service.authorized("Bearer "+env.FULL_BACKUP_TOKEN),true);
  assert.equal(service.start(false).accepted,false);
  assert.equal(service.start(true).accepted,true);
  assert.equal(service.start(true).accepted,false);
  release();await new Promise(r=>setImmediate(r));
  assert.equal(service.status().last.ok,true);
  assert.equal(service.status().running,false);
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
