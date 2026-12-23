"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {drive}=require("../backup");
test("only verified PC ZIP files are publicly shared; folder and plugin backups are untouched",async()=>{
  const old=global.fetch,calls=[];
  const base={name:"world.zip",size:"123",createdTime:"2026-12-23T00:00:00Z",md5Checksum:"a".repeat(32),ownedByMe:true,permissions:[],appProperties:{unnamedBackupJob:"manual-konoha-world",backupFormat:"zip-v1",backupVerified:"yes"}};
  global.fetch=async(url,opts={})=>{
    const u=new URL(url);calls.push({url:u,method:opts.method,body:opts.body});
    if(u.hostname==="oauth2.googleapis.com")return Response.json({access_token:"mock",expires_in:3600});
    if(u.searchParams.has("q")){
      const q=u.searchParams.get("q");
      if(q.includes("mimeType = 'application/vnd.google-apps.folder'"))return Response.json({files:[{id:"manualFolder"}]});
      assert(q.includes("'manualFolder' in parents"));assert(q.includes("manual-konoha-world"));
      return Response.json({files:[{...base,id:"pcZip"},{...base,id:"pluginZip",appProperties:{...base.appProperties,unnamedBackupJob:"konoha-world"}},{...base,id:"unverified",appProperties:{...base.appProperties,backupVerified:"pending"}},{...base,id:"revoked",appProperties:{...base.appProperties,manualWorldPublished:"yes"}}]});
    }
    return Response.json({id:"ok"});
  };
  try{
    const manual=drive({job:"manual-konoha-world",manualWorld:true});
    assert.deepEqual((await manual.manualWorldFiles()).map(x=>x.id),["pcZip","revoked"]);
    await manual.publishManualWorldFiles();
    const writes=calls.filter(c=>["POST","PATCH"].includes(c.method)&&c.url.hostname==="www.googleapis.com");
    assert.equal(writes.length,2);
    assert.equal(writes[0].url.pathname,"/drive/v3/files/pcZip/permissions");
    assert.deepEqual(JSON.parse(writes[0].body),{type:"anyone",role:"reader",allowFileDiscovery:false});
    assert.equal(writes[1].url.pathname,"/drive/v3/files/pcZip");
    await assert.rejects(()=>drive({job:"konoha-world"}).publishManualWorldFiles(),/Not a manual PC backup job/);
  }finally{global.fetch=old;}
});
