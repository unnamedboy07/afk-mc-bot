"use strict";
const path = require("node:path");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { createGzip } = require("node:zlib");
const PERIOD = 3 * 60 * 60 * 1000;
const RETRY = 15 * 60 * 1000;
const CHUNK = 8 * 1024 * 1024;
const API = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const MIME = "application/gzip";
const ZIP_MIME = "application/zip";

function positiveInt(value, fallback, min, max) {
  const n = Number(value || fallback);
  if (!Number.isInteger(n) || n < min || n > max) throw Error("Invalid numeric backup configuration");
  return n;
}
function getConfig(env) {
  if (env.BACKUP_ENABLED !== "true") return null;
  const mode=env.BACKUP_SOURCE_MODE||"world";
  if(!["world","zip"].includes(mode))throw Error("BACKUP_SOURCE_MODE must be world or zip");
  for (const key of ["SFTP_HOST","SFTP_USERNAME","SFTP_PASSWORD","SFTP_HOST_FINGERPRINT",mode==="zip"?"BACKUP_ARCHIVE_DIR":"BACKUP_WORLD_PATHS","GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET","GOOGLE_REFRESH_TOKEN"]) {
    if (!env[key]) throw Error("Missing environment variable: " + key);
  }
  const job = env.BACKUP_JOB_ID || "konoha-world";
  if (!/^[a-zA-Z0-9_-]{1,50}$/.test(job)) throw Error("Invalid BACKUP_JOB_ID");
  const roots = mode==="zip"?[env.BACKUP_ARCHIVE_DIR.trim()]:env.BACKUP_WORLD_PATHS.split(",").map(x => x.trim()).filter(Boolean);
  if (!roots.length || roots.some(p => !p.startsWith("/") || p === "/" || p.split("/").includes(".."))) throw Error("Provide explicit absolute SFTP world paths, not the server root");
  const labels = roots.map(p => path.posix.basename(p));
  if (new Set(labels).size !== labels.length || labels.some(x => !x || x === "." || x === "..")) throw Error("World paths must have distinct folder/file names");
  const fingerprint = env.SFTP_HOST_FINGERPRINT.replace(/^SHA256:/, "").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]{43}$/.test(fingerprint)) throw Error("SFTP_HOST_FINGERPRINT must be an SSH SHA256 base64 fingerprint");
  return { job, roots, mode, keep: positiveInt(env.BACKUP_KEEP, 6, 2, 100), host:env.SFTP_HOST,
    port: positiveInt(env.SFTP_PORT, 22, 1, 65535), username:env.SFTP_USERNAME,
    password:env.SFTP_PASSWORD, fingerprint, clientId:env.GOOGLE_CLIENT_ID,
    clientSecret:env.GOOGLE_CLIENT_SECRET, refreshToken:env.GOOGLE_REFRESH_TOKEN };
}
function oldBackups(files, keep) {
  return [...files].sort((a,b)=> Date.parse(b.createdTime)-Date.parse(a.createdTime) || b.id.localeCompare(a.id)).slice(keep);
}
function sleep(ms) { return new Promise(resolve=>setTimeout(resolve,ms)); }
// The upload total is intentionally unknown until the gzip stream ends.
function progressSnapshot(p, now=Date.now()) {
  if(!p) return null;
  const elapsedSeconds=Math.max(0,(now-p.startedAt)/1000);
  const transferSeconds=p.transferStartedAt===null?0:Math.max(0,(now-p.transferStartedAt)/1000);
  const sourceRemainingBytes=p.sourceTotalBytes===null?null:Math.max(0,p.sourceTotalBytes-p.sourceBytes);
  const uploadRemainingBytes=p.uploadTotalBytes===null?null:Math.max(0,p.uploadTotalBytes-p.uploadedBytes);
  const sourceSpeedBytesPerSecond=transferSeconds>0?p.sourceBytes/transferSeconds:0;
  const uploadSpeedBytesPerSecond=transferSeconds>0?p.uploadedBytes/transferSeconds:0;
  const percent=(done,total)=>total>0?Math.min(100,100*done/total):null;
  return {...p,elapsedSeconds:Math.floor(elapsedSeconds),sourceRemainingBytes,uploadRemainingBytes,sourceSpeedBytesPerSecond,uploadSpeedBytesPerSecond,
    sourcePercent:percent(p.sourceBytes,p.sourceTotalBytes),uploadPercent:percent(p.uploadedBytes,p.uploadTotalBytes),
    sourceEtaSeconds:sourceRemainingBytes===0?0:sourceRemainingBytes!==null&&sourceSpeedBytesPerSecond>0?Math.ceil(sourceRemainingBytes/sourceSpeedBytesPerSecond):null,
    uploadEtaSeconds:uploadRemainingBytes===0?0:uploadRemainingBytes!==null&&uploadSpeedBytesPerSecond>0?Math.ceil(uploadRemainingBytes/uploadSpeedBytesPerSecond):null};
}
function createProgress(state,log) {
  let lastLog=0;
  function begin(stage) {
    const now=Date.now();
    state.status=stage;
    state.progress={stage,startedAt:now,transferStartedAt:null,updatedAt:now,sourceBytes:0,sourceTotalBytes:null,uploadedBytes:0,uploadTotalBytes:null,filesDone:0,filesScanned:0,filesTotal:null};
    lastLog=now;
    log(stage);
  }
  function update(patch={},force=false) {
    if(!state.progress)return;
    const now=Date.now();
    Object.assign(state.progress,patch,{updatedAt:now});
    state.status=state.progress.stage;
    if(force||now-lastLog>=15000) {
      const p=progressSnapshot(state.progress,now);
      const mib=n=>(n/1048576).toFixed(2)+" MiB";
      if(p.stage==="Scanning world files") log("Scanning: "+p.filesScanned+" files found");
      else log(p.stage+": world "+mib(p.sourceBytes)+(p.sourceTotalBytes===null?"":" / "+mib(p.sourceTotalBytes))+(p.sourcePercent===null?"":" ("+p.sourcePercent.toFixed(1)+"%)")+" | "+mib(p.sourceSpeedBytesPerSecond)+"/s | Drive "+mib(p.uploadedBytes)+(p.uploadTotalBytes===null?"":" / "+mib(p.uploadTotalBytes))+" | "+mib(p.uploadSpeedBytesPerSecond)+"/s"+(p.sourceEtaSeconds===null?"":" | world ETA "+p.sourceEtaSeconds+"s")+(p.filesTotal===null?"":" | "+p.filesDone+"/"+p.filesTotal+" files"));
      lastLog=now;
    }
  }
  return {begin,update,clear(){state.progress=null;}};
}
function drive(cfg) {
  let access, expires = 0;
  async function token() {
    if (access && Date.now() < expires) return access;
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method:"POST", body:new URLSearchParams({client_id:cfg.clientId,client_secret:cfg.clientSecret,refresh_token:cfg.refreshToken,grant_type:"refresh_token"}),
      signal:AbortSignal.timeout(30000)
    });
    if (!r.ok) throw Error("Google OAuth token refresh failed (HTTP " + r.status + ")");
    const d=await r.json();
    if (!d.access_token) throw Error("No Google access token returned");
    access=d.access_token; expires=Date.now()+Math.max(0,(d.expires_in||3600)-120)*1000;
    return access;
  }
  async function request(url,opts={}) {
    return fetch(url,{...opts,headers:{Authorization:"Bearer "+await token(),...opts.headers},signal:AbortSignal.timeout(120000),redirect:"manual"});
  }
  async function json(url,opts={}) {
    const r=await request(url,opts);
    if(!r.ok) throw Error("Google Drive request failed (HTTP "+r.status+")");
    return r.json();
  }
  async function list(q, fields="id,name,createdTime,size,md5Checksum,appProperties") {
    const files=[];let pageToken;
    do {
      const params=new URLSearchParams({q,fields:"nextPageToken,files("+fields+")",pageSize:"1000",spaces:"drive"});
      if(pageToken) params.set("pageToken",pageToken);
      const data=await json(API+"?"+params);
      files.push(...(data.files||[]));pageToken=data.nextPageToken;
    } while(pageToken);
    return files;
  }
  const tag="appProperties has { key='unnamedBackupJob' and value='"+cfg.job+"' }";
  async function folder() {
    const matches=await list("trashed = false and mimeType = 'application/vnd.google-apps.folder' and "+tag);
    if(matches.length>1) throw Error("Multiple managed backup folders found; resolve duplicates before backing up");
    if(matches.length) return matches[0].id;
    const d=await json(API+"?fields=id",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:"UNNAMED Minecraft Backups - "+cfg.job,mimeType:"application/vnd.google-apps.folder",appProperties:{unnamedBackupJob:cfg.job}})});
    return d.id;
  }
  // Full server archives contain secrets. Never reuse the public world folder.
  async function assertPrivate(id) {
    if(!/^[\w-]+$/.test(id))throw Error("Invalid Drive file ID");
    const meta=await json(API+"/"+encodeURIComponent(id)+"?fields=id,ownedByMe,trashed,driveId");
    if(meta.ownedByMe!==true||meta.trashed||meta.driveId)throw Error("Private backup must be owned by the authorized account in My Drive");
    let pageToken,owners=0;
    do {
      const params=new URLSearchParams({fields:"nextPageToken,permissions(id,type,role,deleted)",pageSize:"100"});
      if(pageToken)params.set("pageToken",pageToken);
      const data=await json(API+"/"+encodeURIComponent(id)+"/permissions?"+params);
      for(const p of data.permissions||[]){
        if(p.deleted)continue;
        if(p.type!=="user"||p.role!=="owner")throw Error("Full backup destination is shared; remove all non-owner permissions");
        owners++;
      }
      pageToken=data.nextPageToken;
    }while(pageToken);
    if(owners!==1)throw Error("Unable to verify owner-only Drive permissions");
  }
  async function findPrivateFolder() {
    const matches=await list("trashed = false and mimeType = 'application/vnd.google-apps.folder' and "+tag+" and appProperties has { key='fullServerPrivate' and value='v1' }");
    if(matches.length>1)throw Error("Multiple private full-backup folders found");
    return matches[0]?.id||null;
  }
  async function privateFolder() {
    const existing=await findPrivateFolder();
    const id=existing||(await json(API+"?fields=id",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:(cfg.manualWorld?"UNNAMED Private Manual World Backups - ":"UNNAMED Private Full Server Backups - ")+cfg.job,mimeType:"application/vnd.google-apps.folder",parents:["root"],appProperties:{unnamedBackupJob:cfg.job,fullServerPrivate:"v1"}})})).id;
    await assertPrivate(id);
    return id;
  }
  async function files(id, fields) {
    if(!/^[\w-]+$/.test(id)) throw Error("Invalid Drive folder ID");
    return list("'"+id+"' in parents and trashed = false and ((mimeType = '"+MIME+"' and appProperties has { key='backupFormat' and value='tar-gzip-v1' }) or (mimeType = '"+ZIP_MIME+"' and appProperties has { key='backupFormat' and value='zip-v1' })) and "+tag+" and appProperties has { key='backupVerified' and value='yes' }",fields);
  }
  // Only the dedicated PC ZIP job may be published. No folder or plugin backup permissions change.
  const manualFields="id,name,createdTime,size,md5Checksum,appProperties,resourceKey,permissions(type,role),copyRequiresWriterPermission,downloadRestrictions(effectiveDownloadRestrictionWithContext(restrictedForReaders)),capabilities(canDownload),ownedByMe,driveId";
  async function manualWorldFiles(){
    if(cfg.manualWorld!==true||!/^manual-[A-Za-z0-9_-]+$/.test(cfg.job))throw Error("Not a manual PC backup job");
    const id=await findPrivateFolder();
    if(!id)return [];
    return (await files(id,manualFields)).filter(f=>f.ownedByMe===true&&!f.driveId&&f.appProperties?.backupFormat==="zip-v1"&&f.appProperties?.backupVerified==="yes"&&f.appProperties?.unnamedBackupJob===cfg.job&&/^[\w-]+$/.test(f.id||"")&&/\.zip$/i.test(f.name||"")&&Number(f.size)>0&&/^[a-f0-9]{32}$/i.test(f.md5Checksum||""));
  }
  async function publishManualWorldFiles(onlyId=null){
    const verified=await manualWorldFiles();
    if(onlyId&&!verified.some(f=>f.id===onlyId))throw Error("Verified PC backup not found");
    for(const f of verified){
      if(onlyId&&f.id!==onlyId)continue;
      // Respect a manual sharing revocation after the initial publication.
      if(f.appProperties?.manualWorldPublished==="yes")continue;
      if(!f.permissions?.some(p=>p.type==="anyone"&&["reader","commenter","writer"].includes(p.role))){
        await json(API+"/"+encodeURIComponent(f.id)+"/permissions?fields=id",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({type:"anyone",role:"reader",allowFileDiscovery:false})});
      }
      await json(API+"/"+encodeURIComponent(f.id)+"?fields=id",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({appProperties:{manualWorldPublished:"yes"}})});
    }
  }
  async function upload(stream,folderId,progress,backupStartedAt=new Date().toISOString(),source=null) {
    if(cfg.privateFull)await assertPrivate(folderId);
    const mime=source?ZIP_MIME:MIME;
    const format=source?"zip-v1":"tar-gzip-v1";
    const sourceProps=source?{sourceArchiveKey:source.key,sourceArchiveName:source.name,sourceArchiveModifiedAt:source.modifiedAt}:{};
    const expectedSize=source?source.size:null;
    const uploadStartedAt=new Date().toISOString();
    const stamp=uploadStartedAt.replace(/[:.]/g,"-");
    const init=await request(UPLOAD+"?uploadType=resumable&fields=id,size,md5Checksum,createdTime,name",{
      method:"POST",headers:{"Content-Type":"application/json","X-Upload-Content-Type":mime,...(expectedSize===null?{}:{"X-Upload-Content-Length":String(expectedSize)})},
      body:JSON.stringify({name:source?cfg.job+"-"+stamp+".zip":cfg.job+"-"+stamp+".tar.gz",mimeType:mime,parents:[folderId],appProperties:{unnamedBackupJob:cfg.job,backupFormat:format,backupVerified:"pending",backupStartedAt,backupUploadStartedAt:uploadStartedAt,...sourceProps}})
    });
    if(!init.ok) throw Error("Drive upload initialization failed (HTTP "+init.status+")");
    const location=init.headers.get("location");
    if(!location || new URL(location).protocol!=="https:" || new URL(location).hostname!=="www.googleapis.com") throw Error("Unexpected resumable upload endpoint");
    await init.body?.cancel();
    let offset=0;
    // Retain only the current compressed chunk until Drive acknowledges it.
    // When the total is unknown, use /*; the final request supplies the exact length.
    async function sendChunk(data,total,final=false) {
      const start=offset,end=start+data.length;
      let attempts=0,query=false;
      while(attempts<6) {
        let res;
        try {
          if(query) {
            res=await request(location,{method:"PUT",headers:{"Content-Length":"0","Content-Range":"bytes */"+(total===null?"*":total)},body:Buffer.alloc(0)});
          } else {
            const body=data.subarray(offset-start);
            res=await request(location,{method:"PUT",headers:{"Content-Type":mime,"Content-Length":String(body.length),"Content-Range":"bytes "+offset+"-"+(end-1)+"/"+(total===null?"*":total)},body});
          }
        } catch(err) {
          query=true;await sleep(1000*++attempts);continue;
        }
        if(res.status===429||res.status>=500) {
          await res.body?.cancel();query=true;await sleep(1000*++attempts);continue;
        }
        if(res.status===200||res.status===201) {
          if(!final)throw Error("Drive completed an upload before the final chunk");
          const completed=await res.json();
          offset=end;progress.update({uploadedBytes:offset},true);
          return completed;
        }
        if(res.status!==308) {
          await res.body?.cancel();
          throw Error("Drive upload failed (HTTP "+res.status+")");
        }
        const range=res.headers.get("range");
        const match=range&&/^bytes=0-(\d+)$/.exec(range);
        const next=match?Number(match[1])+1:0;
        await res.body?.cancel();
        if(!Number.isSafeInteger(next)||next<start||next>end)throw Error("Drive acknowledgement outside the buffered chunk; retrying requires a fresh backup");
        if(next>offset)attempts=0;else attempts++;
        offset=next;progress.update({uploadedBytes:offset});
        if(offset===end&&!final)return null;
        query=offset===end;
        if(attempts)await sleep(1000*attempts);
      }
      throw Error("Drive upload made no progress after repeated attempts");
    }
    const hash=crypto.createHash("md5");
    let buffer=Buffer.allocUnsafe(CHUNK),used=0,size=0;
    for await(const part of stream) {
      const data=Buffer.isBuffer(part)?part:Buffer.from(part);
      hash.update(data);size+=data.length;
      if(expectedSize!==null&&size>expectedSize)throw Error("Source ZIP grew during transfer");
      let at=0;
      while(at<data.length) {
        // Keep one full chunk pending so an exactly aligned final chunk can carry the true total.
        if(used===CHUNK){await sendChunk(buffer,expectedSize);buffer=Buffer.allocUnsafe(CHUNK);used=0;}
        const n=Math.min(CHUNK-used,data.length-at);
        data.copy(buffer,used,at,at+n);used+=n;at+=n;
      }
    }
    if(size<=0||used<=0)throw Error("Empty compressed archive");
    if(expectedSize!==null&&size!==expectedSize)throw Error("Source ZIP length changed during transfer");
    progress.update({uploadTotalBytes:size,stage:"Finishing Google Drive upload"},true);
    const completed=await sendChunk(buffer.subarray(0,used),size,true);
    progress.update({stage:"Verifying Google Drive archive"},true);
    if(!completed?.id||Number(completed.size)!==size||completed.md5Checksum!==hash.digest("hex"))throw Error("Drive upload verification failed; previous backups retained");
    // Only verified archives can trigger retention, including after a restart.
    if(cfg.privateFull){await assertPrivate(folderId);await assertPrivate(completed.id);}
    const backupCompletedAt=new Date().toISOString();
    return json(API+"/"+encodeURIComponent(completed.id)+"?fields=id,size,md5Checksum,createdTime,name,appProperties",{
      method:"PATCH",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({appProperties:{unnamedBackupJob:cfg.job,backupFormat:format,backupVerified:"yes",backupStartedAt,backupUploadStartedAt:uploadStartedAt,backupCompletedAt,...sourceProps}})
    });
  }
  async function prune(folderId) {
    const history=await files(folderId);
    // Only our own tagged archives in the managed folder are eligible.
    // Never delete unverified files: preserve them for manual inspection.
    const verified=history.filter(f=>f.md5Checksum && Number(f.size)>0);
    for(const old of oldBackups(verified,cfg.keep)) {
      const r=await request(API+"/"+encodeURIComponent(old.id),{method:"DELETE"});
      if(!r.ok && r.status!==404) throw Error("Drive retention cleanup failed (HTTP "+r.status+")");
      await r.body?.cancel();
    }
    return files(folderId);
  }
  async function directStatus(){
    const matches=await list("trashed = false and "+tag+" and appProperties has { key='directStatus' and value='v1' }","id,appProperties");
    if(matches.length>1)throw Error("Multiple direct upload status files found.");
    return matches[0]||null;
  }
  async function requestDirectUpload(id,stamp){
    if(!/^[\w-]+$/.test(id)||!/^\d{13}-[a-f0-9]{16}$/.test(stamp))throw Error("Invalid direct upload request");
    return json(API+"/"+encodeURIComponent(id)+"?fields=id,appProperties",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({appProperties:{manualRequest:stamp}})});
  }
  async function fullDirectStatus(){
    const matches=await list("trashed = false and "+tag+" and appProperties has { key='fullDirectStatus' and value='v1' }","id,appProperties");
    if(matches.length>1)throw Error("Multiple full backup status markers found");
    if(!matches.length)return null;
    await assertPrivate(matches[0].id);
    return matches[0];
  }
  async function requestFullDirect(id,stamp){
    if(!/^[\w-]+$/.test(id)||!/^\d{13}-[a-f0-9]{16}$/.test(stamp))throw Error("Invalid full backup request");
    await assertPrivate(id);
    return json(API+"/"+encodeURIComponent(id)+"?fields=id,appProperties",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({appProperties:{request:stamp}})});
  }
  return {folder,files,upload,prune,directStatus,requestDirectUpload,privateFolder,assertPrivate,fullDirectStatus,requestFullDirect,manualWorldFiles,publishManualWorldFiles};
}
// Minimal POSIX ustar/PAX archive encoding: no temporary files or extra dependencies.
function tarHeader(name,size,mtime,type) {
  const h=Buffer.alloc(512);
  function write(value,at,len){const b=Buffer.from(value,"utf8");if(b.length>len)throw Error("Tar header field too long");b.copy(h,at);}
  function octal(value,at,len) {
    if(!Number.isSafeInteger(value)||value<0)throw Error("Invalid tar metadata");
    const v=value.toString(8);
    if(v.length>=len)throw Error("Tar entry exceeds supported size");
    write(v.padStart(len-1,"0")+"\0",at,len);
  }
  write(name,0,100);octal(type==="5"?0o755:0o644,100,8);
  octal(0,108,8);octal(0,116,8);octal(size,124,12);octal(mtime,136,12);
  h.fill(32,148,156);write(type,156,1);write("ustar\0",257,6);write("00",263,2);
  const checksum=h.reduce((a,b)=>a+b,0);
  write(checksum.toString(8).padStart(6,"0")+"\0 ",148,8);
  return h;
}
function paxRecord(key,value) {
  const body=" "+key+"="+value+"\n";
  const bodyLen=Buffer.byteLength(body);
  let len=bodyLen+1;
  while(String(len).length+bodyLen!==len)len=String(len).length+bodyLen;
  return Buffer.from(String(len)+body);
}
function padTar(size){return Buffer.alloc((512-size%512)%512);}
function* entryHeaders(name,size,mtime,type,index) {
  // PAX path preserves long names and non-ASCII names losslessly.
  if(Buffer.byteLength(name)>100||! /^[\x20-\x7e]+$/.test(name)) {
    const rec=paxRecord("path",name);
    yield tarHeader("PaxHeaders/entry-"+index,rec.length,mtime,"x");
    yield rec;yield padTar(rec.length);
    name="PaxEntry-"+index+(type==="5"?"/":"");
  }
  yield tarHeader(name,size,mtime,type);
}
async function streamWorld(cfg,progress,consume) {
  const { Client }=require("ssh2");
  const conn=new Client();
  let connectionError;
  conn.on("error",err=>{connectionError=err;});
  try {
    await new Promise((resolve,reject)=>{
      conn.once("ready",resolve);conn.once("error",reject);conn.once("close",()=>reject(Error("SFTP connection closed before ready")));
      conn.connect({host:cfg.host,port:cfg.port,username:cfg.username,password:cfg.password,
        hostVerifier:key=>crypto.createHash("sha256").update(key).digest("base64").replace(/=+$/,"")===cfg.fingerprint,
        readyTimeout:30000,keepaliveInterval:15000,keepaliveCountMax:3});
    });
    const sftp=await new Promise((resolve,reject)=>conn.sftp((err,s)=>err?reject(err):resolve(s)));
    const call=(method,...args)=>new Promise((resolve,reject)=>sftp[method](...args,(err,result)=>err?reject(err):resolve(result)));
    const plan=[];let total=0,files=0;
    const full=cfg.privateFull===true;
    const excluded=(remote,name)=>name==="."||name===".."||name==="session.lock"||(full&&remote==="/"&&name==="backups");
    progress.update({stage:full?"Scanning full server files":"Scanning world files"},true);
    async function scan(remote,relative) {
      if(connectionError)throw connectionError;
      const info=await call("lstat",remote);
      if(info.isDirectory()) {
        plan.push({remote,relative,dir:true,mtime:info.mtime});
        for(const item of await call("readdir",remote)) {
          const name=item.filename;
          if(excluded(remote,name))continue;
          if(!name||name.includes("/")||name.includes("\\")||name.includes("\0"))throw Error("Unsafe remote file name");
          await scan(path.posix.join(remote,name),relative+"/"+name);
        }
      } else if(info.isFile()) {
        if(!Number.isSafeInteger(info.size)||info.size<0)throw Error("Invalid remote file size");
        plan.push({remote,relative,dir:false,size:info.size,mtime:info.mtime});
        total+=info.size;progress.update({filesScanned:++files});
      } else throw Error("Unsupported source entry (symlink or special file): "+path.posix.basename(remote));
    }
    if(full){
      if(!(await call("lstat","/server.properties")).isFile()||!(await call("lstat","/plugins")).isDirectory())throw Error("SFTP root is not a Minecraft server directory");
    }
    for(const root of cfg.roots)await scan(root,full?"./server":"./"+path.posix.basename(root));
    if(!files)throw Error("No source files found");
    progress.update({stage:full?"Archiving full server to Google Drive":"Streaming world to Google Drive",sourceTotalBytes:total,filesTotal:files,transferStartedAt:Date.now()},true);
    async function* archive() {
      let bytes=0,count=0,index=0;
      for(const item of plan) {
        if(connectionError)throw connectionError;
        index++;
        const info=await call("lstat",item.remote);
        const mtime=Number.isSafeInteger(info.mtime)&&info.mtime>=0?info.mtime:0;
        if(item.dir) {
          if(!info.isDirectory())throw Error("Source directory changed during backup");
          yield* entryHeaders(item.relative+"/",0,mtime,"5",index);continue;
        }
        if(!info.isFile()||!Number.isSafeInteger(info.size)||info.size<0)throw Error("Source file changed type or size is invalid");
        if(full&&(info.size!==item.size||info.mtime!==item.mtime))throw Error("Source changed since scan; stop server and retry");
        total+=info.size-item.size;progress.update({sourceTotalBytes:total});
        yield* entryHeaders(item.relative,info.size,mtime,"0",index);
        let read=0;
        for await(const data of sftp.createReadStream(item.remote)) {
          read+=data.length;
          if(read>info.size)throw Error("A source file grew during backup: "+path.posix.basename(item.remote));
          progress.update({sourceBytes:bytes+read});
          yield data;
        }
        const after=await call("lstat",item.remote);
        if(!after.isFile()||read!==info.size||after.size!==info.size||after.mtime!==info.mtime)throw Error("A source file changed during backup: "+path.posix.basename(item.remote));
        bytes+=read;count++;
        progress.update({sourceBytes:bytes,filesDone:count});
        yield padTar(read);
      }
      if(full){
        progress.update({stage:"Checking stopped-server snapshot"},true);
        const children=new Map();
        for(const item of plan){
          if(item.remote==="/")continue;
          const parent=path.posix.dirname(item.remote);
          if(!children.has(parent))children.set(parent,[]);
          children.get(parent).push(path.posix.basename(item.remote));
        }
        for(const item of plan){
          const info=await call("lstat",item.remote);
          if(info.mtime!==item.mtime||(item.dir?!info.isDirectory():!info.isFile()||info.size!==item.size))throw Error("Source changed during snapshot; stop server and retry");
          if(item.dir){
            const expected=(children.get(item.remote)||[]).sort();
            const actual=(await call("readdir",item.remote)).map(p=>p.filename).filter(n=>!excluded(item.remote,n)).sort();
            if(JSON.stringify(expected)!==JSON.stringify(actual))throw Error("Source directory contents changed; stop server and retry");
          }
        }
      }
      yield Buffer.alloc(1024);
      progress.update({sourceBytes:bytes,filesDone:count},true);
    }
    const source=Readable.from(archive(),{objectMode:false,highWaterMark:65536});
    const gzip=createGzip({level:6});
    const pumping=pipeline(source,gzip);
    pumping.catch(()=>{}); // Also awaited below; avoid a transient unhandled rejection.
    try {
      const result=await consume(gzip);
      await pumping;
      return result;
    } finally {
      source.destroy();gzip.destroy();
    }
  } finally {conn.end();}
}

// Validate that the ZIP ends in a complete central-directory record. This is
// a completion guard, not a full decompression/CRC or Minecraft consistency test.
function completeZipTail(tail,size) {
  if(!Number.isSafeInteger(size)||size<22||tail.length<22||tail.length>size)return false;
  for(let i=tail.length-22;i>=0;i--){
    if(tail.readUInt32LE(i)!==0x06054b50||i+22+tail.readUInt16LE(i+20)!==tail.length)continue;
    if(tail.readUInt16LE(i+4)!==0||tail.readUInt16LE(i+6)!==0)return false;
    const diskEntries=tail.readUInt16LE(i+8),entries=tail.readUInt16LE(i+10);
    const dirSize=tail.readUInt32LE(i+12),dirOffset=tail.readUInt32LE(i+16);
    // ZIP64 is deliberately rejected rather than accepting unchecked offsets.
    return entries>0&&entries!==0xffff&&diskEntries===entries&&dirSize>0&&dirSize!==0xffffffff&&dirOffset!==0xffffffff&&dirOffset+dirSize===size-tail.length+i;
  }
  return false;
}
async function streamReadyZip(cfg,history,progress,consume) {
  const {Client}=require("ssh2");
  const conn=new Client();
  let connectionError;
  conn.on("error",err=>{connectionError=err;});
  try {
    await new Promise((resolve,reject)=>{
      conn.once("ready",resolve);conn.once("error",reject);conn.once("close",()=>reject(Error("SFTP connection closed before ready")));
      conn.connect({host:cfg.host,port:cfg.port,username:cfg.username,password:cfg.password,
        hostVerifier:key=>crypto.createHash("sha256").update(key).digest("base64").replace(/=+$/,"")===cfg.fingerprint,
        readyTimeout:30000,keepaliveInterval:15000,keepaliveCountMax:3});
    });
    const sftp=await new Promise((resolve,reject)=>conn.sftp((err,s)=>err?reject(err):resolve(s)));
    const call=(method,...args)=>new Promise((resolve,reject)=>sftp[method](...args,(err,result)=>err?reject(err):resolve(result)));
    const root=cfg.roots[0];
    const rootInfo=await call("lstat",root);
    if(!rootInfo.isDirectory())throw Error("BACKUP_ARCHIVE_DIR must be a directory");
    const candidates=[];
    for(const item of await call("readdir",root)){
      const name=item.filename;
      if(!/^Backup-world-[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}--[0-9]{2}-[0-9]{2}\.zip$/i.test(name))continue;
      const remote=path.posix.join(root,name);
      const info=await call("lstat",remote);
      if(!info.isFile()||!Number.isSafeInteger(info.size)||info.size<22||!Number.isFinite(info.mtime))continue;
      candidates.push({name,remote,size:info.size,mtime:info.mtime});
    }
    candidates.sort((a,b)=>b.mtime-a.mtime||b.name.localeCompare(a.name));
    const candidate=candidates[0];
    if(!candidate)return null;
    // A quiet period plus EOCD and a final unchanged-file check guard against
    // a plugin still writing the archive. Do not delete local snapshots.
    if(Date.now()-candidate.mtime*1000<90000)return null;
    const modifiedAt=new Date(candidate.mtime*1000).toISOString();
    const key=crypto.createHash("sha256").update(candidate.name+"\0"+candidate.size+"\0"+candidate.mtime).digest("hex");
    const already=history.some(f=>f.appProperties?.sourceArchiveKey===key);
    const newestUploaded=Math.max(0,...history.map(f=>Date.parse(f.appProperties?.sourceArchiveModifiedAt||"")||0));
    if(already||candidate.mtime*1000<newestUploaded)return null;
    const tailStart=Math.max(0,candidate.size-65557);
    const tailParts=[];
    for await(const part of sftp.createReadStream(candidate.remote,{start:tailStart,end:candidate.size-1}))tailParts.push(part);
    const tail=Buffer.concat(tailParts);
    if(tail.length!==candidate.size-tailStart||!completeZipTail(tail,candidate.size))return null;
    const unchanged=info=>info.isFile()&&info.size===candidate.size&&info.mtime===candidate.mtime;
    if(!unchanged(await call("lstat",candidate.remote)))return null;
    const startedAt=new Date().toISOString();
    progress.begin("Streaming completed ZIP to Google Drive");
    progress.update({sourceKind:"zip",sourceTotalBytes:candidate.size,uploadTotalBytes:candidate.size,filesTotal:1,transferStartedAt:Date.now()},true);
    async function* read(){
      let bytes=0;
      for await(const data of sftp.createReadStream(candidate.remote)){
        if(connectionError)throw connectionError;
        bytes+=data.length;
        if(bytes>candidate.size)throw Error("Source ZIP grew during transfer");
        progress.update({sourceBytes:bytes});
        yield data;
      }
      if(bytes!==candidate.size||!unchanged(await call("lstat",candidate.remote)))throw Error("Source ZIP changed during transfer");
      progress.update({filesDone:1,sourceBytes:bytes},true);
    }
    return await consume(read(),startedAt,{name:candidate.name,size:candidate.size,key,modifiedAt});
  } finally {conn.end();}
}

function createBackupService(env=process.env) {
  const state={enabled:false,status:"Disabled",lastSuccess:null,nextBackup:null,retained:null,keep:null,progress:null,lastBytes:null,sourceMode:null,lastManualCheck:null};
  let cfg, timer, stopped=false, running=false, retryAt=0;
  const log=msg=>console.log("[Backup] "+msg);
  const progress=createProgress(state,log);
  try { cfg=getConfig(env); }
  catch(err) { state.status="Configuration required";log(err.message); }
  if(!cfg) return {start(){},stop(){},forceUpload:()=>({accepted:false,code:"disabled",message:"Backups are disabled or not configured."}),status:()=>({...state,running:false})};
  state.enabled=true;state.keep=cfg.keep;state.sourceMode=cfg.mode;state.status="Waiting";
  const remote=drive(cfg);
  async function tick(manual=false) {
    if(stopped||running||(!manual&&Date.now()<retryAt)) return;
    running=true;
    if(manual){state.lastManualCheck={at:new Date().toISOString(),status:"Checking for a completed ZIP"};log("Manual upload check requested");}
    state.status=cfg.mode==="zip"?"Checking for completed DriveBackupV2 ZIP":"Checking backup schedule";
    try {
      const folderId=await remote.folder();
      const history=await remote.files(folderId);
      const latest=history.filter(f=>f.md5Checksum&&Number(f.size)>0).sort((a,b)=>Date.parse(b.createdTime)-Date.parse(a.createdTime))[0];
      if(latest) {state.lastSuccess=latest.createdTime;state.lastBytes=Number(latest.size);state.nextBackup=cfg.mode==="zip"?null:new Date(Date.parse(latest.createdTime)+PERIOD).toISOString();}
      state.retained=history.length;
      let uploaded;
      if(cfg.mode==="zip"){
        state.status="Waiting for completed DriveBackupV2 ZIP";
        uploaded=await streamReadyZip(cfg,history,progress,(stream,startedAt,source)=>remote.upload(stream,folderId,progress,startedAt,source));
        if(!uploaded){if(manual)state.lastManualCheck.status="No new eligible completed ZIP found. Already uploaded, unfinished or unavailable archives are skipped.";return;}
      }else{
        if(latest && Date.now()<Date.parse(latest.createdTime)+PERIOD) {state.status="Waiting";return;}
        log("Starting "+cfg.job);
        const backupStartedAt=new Date().toISOString();
        progress.begin("Connecting to SFTP");
        uploaded=await streamWorld(cfg,progress,stream=>remote.upload(stream,folderId,progress,backupStartedAt));
      }
      if(!uploaded?.id||!Number(uploaded.size))throw Error("Missing verified archive metadata");
      const size=Number(uploaded.size);
      state.lastBytes=size;
      state.lastSuccess=uploaded.createdTime||new Date().toISOString();
      state.nextBackup=cfg.mode==="zip"?null:new Date(Date.parse(state.lastSuccess)+PERIOD).toISOString();
      progress.update({stage:"Verified; rotating old backups"},true);
      state.retained=(await remote.prune(folderId)).length;
      state.status=cfg.mode==="zip"?"Waiting for completed DriveBackupV2 ZIP":"Waiting";progress.clear();
      log("Verified "+size+" bytes; "+state.retained+" backup(s) retained");
      if(manual)state.lastManualCheck.status="Upload verified successfully.";
    } catch(err) {
      state.status="Failed; retry in 15 minutes";progress.clear();
      retryAt=Date.now()+RETRY;state.nextBackup=new Date(retryAt).toISOString();
      log("Backup failed: "+err.message);
      if(manual)state.lastManualCheck.status="Upload check failed; automatic retry in 15 minutes. See Altare logs.";
    } finally {
      progress.clear();running=false;
    }
  }
  let lastForcedAt=null;
  function forceUpload(){
    if(stopped)return {accepted:false,code:"disabled",message:"Backup service is stopped."};
    if(cfg.mode!=="zip")return {accepted:false,code:"mode",message:"Manual ZIP upload requires BACKUP_SOURCE_MODE=zip."};
    if(running)return {accepted:false,code:"busy",message:"A backup check or upload is already running."};
    if(lastForcedAt!==null&&Date.now()-lastForcedAt<15000)return {accepted:false,code:"cooldown",message:"Please allow 15 seconds between manual checks."};
    lastForcedAt=Date.now();retryAt=0;state.nextBackup=null;
    void tick(true);
    return {accepted:true,code:"accepted",message:"Checking for a new completed ZIP now."};
  }
  return {forceUpload,start(){if(timer||stopped)return;log("Enabled: "+(cfg.mode==="zip"?"watching completed DriveBackupV2 ZIPs every minute":"every 3 hours")+", "+cfg.keep+" copies");timer=setInterval(()=>void tick(),60000);void tick();},stop(){stopped=true;clearInterval(timer);},status:()=>({...state,running,progress:progressSnapshot(state.progress),lastManualCheck:state.lastManualCheck?{...state.lastManualCheck}:null})};
}
module.exports={createBackupService,getConfig,oldBackups,progressSnapshot,entryHeaders,padTar,drive,completeZipTail,streamWorld,createProgress};
