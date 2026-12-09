"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {getConfig,oldBackups,createBackupService}=require("../backup");
const env={BACKUP_ENABLED:"true",SFTP_HOST:"example.com",SFTP_USERNAME:"user",SFTP_PASSWORD:"secret",SFTP_HOST_FINGERPRINT:"A".repeat(43),BACKUP_WORLD_PATHS:"/world,/world_nether,/world_the_end",GOOGLE_CLIENT_ID:"client",GOOGLE_CLIENT_SECRET:"secret",GOOGLE_REFRESH_TOKEN:"refresh"};
test("disabled service needs no credentials",()=>{assert.equal(getConfig({}),null);assert.equal(createBackupService({}).status().enabled,false);});
test("six copies by default; five configurable",()=>{assert.equal(getConfig(env).keep,6);assert.equal(getConfig({...env,BACKUP_KEEP:"5"}).keep,5);});
test("invalid source and missing credentials fail closed",()=>{assert.throws(()=>getConfig({...env,BACKUP_WORLD_PATHS:"/"}));assert.throws(()=>getConfig({...env,SFTP_PASSWORD:""}));});
test("retain newest six independent of order",()=>{const files=Array.from({length:8},(_,i)=>({id:String(i),createdTime:new Date(i*10800000).toISOString()}));assert.deepEqual(oldBackups(files.reverse(),6).map(f=>f.id),["1","0"]);});
