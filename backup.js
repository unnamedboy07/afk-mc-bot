"use strict";
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const { spawn } = require("node:child_process");
const PERIOD = 3 * 60 * 60 * 1000;
const RETRY = 15 * 60 * 1000;
const CHUNK = 8 * 1024 * 1024;
const API = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const MIME = "application/gzip";

function positiveInt(value, fallback, min, max) {
  const n = Number(value || fallback);
  if (!Number.isInteger(n) || n < min || n > max) throw Error("Invalid numeric backup configuration");
  return n;
}
function getConfig(env) {
  if (env.BACKUP_ENABLED !== "true") return null;
  for (const key of ["SFTP_HOST","SFTP_USERNAME","SFTP_PASSWORD","SFTP_HOST_FINGERPRINT","BACKUP_WORLD_PATHS","GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET","GOOGLE_REFRESH_TOKEN"]) {
    if (!env[key]) throw Error("Missing environment variable: " + key);
  }
  const job = env.BACKUP_JOB_ID || "konoha-world";
  if (!/^[a-zA-Z0-9_-]{1,50}$/.test(job)) throw Error("Invalid BACKUP_JOB_ID");
  const roots = env.BACKUP_WORLD_PATHS.split(",").map(x => x.trim()).filter(Boolean);
  if (!roots.length || roots.some(p => !p.startsWith("/") || p === "/" || p.split("/").includes(".."))) throw Error("Provide explicit absolute SFTP world paths, not the server root");
  const labels = roots.map(p => path.posix.basename(p));
  if (new Set(labels).size !== labels.length || labels.some(x => !x || x === "." || x === "..")) throw Error("World paths must have distinct folder/file names");
  const fingerprint = env.SFTP_HOST_FINGERPRINT.replace(/^SHA256:/, "").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]{43}$/.test(fingerprint)) throw Error("SFTP_HOST_FINGERPRINT must be an SSH SHA256 base64 fingerprint");
  return { job, roots, keep: positiveInt(env.BACKUP_KEEP, 6, 2, 100), host:env.SFTP_HOST,
    port: positiveInt(env.SFTP_PORT, 22, 1, 65535), username:env.SFTP_USERNAME,
    password:env.SFTP_PASSWORD, fingerprint, clientId:env.GOOGLE_CLIENT_ID,
    clientSecret:env.GOOGLE_CLIENT_SECRET, refreshToken:env.GOOGLE_REFRESH_TOKEN,
    tempDir:env.BACKUP_TEMP_DIR || os.tmpdir() };
}
function oldBackups(files, keep) {
  return [...files].sort((a,b)=> Date.parse(b.createdTime)-Date.parse(a.createdTime) || b.id.localeCompare(a.id)).slice(keep);
}
function sleep(ms) { return new Promise(resolve=>setTimeout(resolve,ms)); }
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
  async function list(q) {
    const files=[];let pageToken;
    do {
      const params=new URLSearchParams({q,fields:"nextPageToken,files(id,name,createdTime,size,md5Checksum,appProperties)",pageSize:"1000",spaces:"drive"});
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
  async function files(id) {
    if(!/^[\w-]+$/.test(id)) throw Error("Invalid Drive folder ID");
    return list("'"+id+"' in parents and trashed = false and mimeType = '"+MIME+"' and "+tag+" and appProperties has { key='backupFormat' and value='tar-gzip-v1' } and appProperties has { key='backupVerified' and value='yes' }");
  }
  async function upload(local,folderId,hash,size) {
    const stamp=new Date().toISOString().replace(/[:.]/g,"-");
    const init=await request(UPLOAD+"?uploadType=resumable&fields=id,size,md5Checksum,createdTime,name",{
      method:"POST",headers:{"Content-Type":"application/json","X-Upload-Content-Type":MIME,"X-Upload-Content-Length":String(size)},
      body:JSON.stringify({name:cfg.job+"-"+stamp+".tar.gz",mimeType:MIME,parents:[folderId],appProperties:{unnamedBackupJob:cfg.job,backupFormat:"tar-gzip-v1",backupVerified:"pending"}})
    });
    if(!init.ok) throw Error("Drive upload initialization failed (HTTP "+init.status+")");
    const location=init.headers.get("location");
    if(!location || new URL(location).protocol!=="https:" || new URL(location).hostname!=="www.googleapis.com") throw Error("Unexpected resumable upload endpoint");
    const fd=await fsp.open(local,"r");
    let offset=0, failures=0, completed;
    try {
      while(offset<size && !completed) {
        const end=Math.min(offset+CHUNK,size);
        const body=Buffer.allocUnsafe(end-offset);
        const {bytesRead}=await fd.read(body,0,body.length,offset);
        if(bytesRead!==body.length) throw Error("Local archive changed during upload");
        let res;
        try {
          res=await request(location,{method:"PUT",headers:{"Content-Type":MIME,"Content-Length":String(body.length),"Content-Range":"bytes "+offset+"-"+(end-1)+"/"+size},body});
        } catch(err) {
          if(++failures>5) throw Error("Drive upload interrupted repeatedly");
          await sleep(1000*failures);
        }
        if(!res || res.status===429 || res.status>=500) {
          if(res && ++failures>5) throw Error("Drive upload failed repeatedly (HTTP "+res.status+")");
          if(res) await res.body?.cancel();
          await sleep(1000*failures);
          res=await request(location,{method:"PUT",headers:{"Content-Length":"0","Content-Range":"bytes */"+size},body:Buffer.alloc(0)});
        }
        if(res.status===200 || res.status===201) { completed=await res.json();break; }
        if(res.status!==308) throw Error("Drive upload failed (HTTP "+res.status+")");
        const range=res.headers.get("range");
        const match=range && /^bytes=0-(\d+)$/.exec(range);
        const next=match?Number(match[1])+1:0;
        if(next<0 || next>size) throw Error("Invalid Drive upload range");
        if(next<=offset && ++failures>5) throw Error("Drive upload made no progress");
        if(next>offset) failures=0;
        offset=next;
        await res.body?.cancel();
      }
    } finally { await fd.close(); }
    if(!completed?.id || Number(completed.size)!==size || completed.md5Checksum!==hash) throw Error("Drive upload verification failed; previous backups retained");
    // Mark an archive verified only after the returned checksum AND size match.
    // Pending uploads cannot trigger rotation, even after an app restart.
    const marked=await json(API+"/"+encodeURIComponent(completed.id)+"?fields=id,size,md5Checksum,createdTime,name",{
      method:"PATCH",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({appProperties:{unnamedBackupJob:cfg.job,backupFormat:"tar-gzip-v1",backupVerified:"yes"}})
    });
    return marked;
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
  return {folder,files,upload,prune};
}
async function copyWorld(cfg, stage, log) {
  const { Client }=require("ssh2"); // Lazy load: disabled backups never affect bots.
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
    let count=0, bytes=0;
    async function copy(remote,local) {
      if(connectionError) throw connectionError;
      const info=await call("lstat",remote);
      if(info.isDirectory()) {
        await fsp.mkdir(local,{recursive:true,mode:0o700});
        for(const item of await call("readdir",remote)) {
          const name=item.filename;
          if(name==="."||name===".."||name==="session.lock") continue;
          if(!name || name.includes("/") || name.includes("\\") || name.includes("\0")) throw Error("Unsafe remote file name");
          await copy(path.posix.join(remote,name),path.join(local,name));
        }
      } else if(info.isFile()) {
        // Check the size and mtime before and after each read; abort if detected changes.
        await pipeline(sftp.createReadStream(remote),fs.createWriteStream(local,{mode:0o600,flags:"wx"}));
        const after=await call("lstat",remote);
        const saved=await fsp.stat(local);
        if(!after.isFile() || saved.size!==info.size || after.size!==info.size || after.mtime!==info.mtime) throw Error("A source file changed during backup: "+path.posix.basename(remote));
        count++;bytes+=saved.size;
      } else throw Error("Unsupported source entry (symlink or special file): "+path.posix.basename(remote));
    }
    for(const root of cfg.roots) await copy(root,path.join(stage,path.posix.basename(root)));
    if(!count) throw Error("No source files found");
    log("Downloaded "+count+" files ("+bytes+" bytes)");
  } finally { conn.end(); }
}
async function makeArchive(stage, archive) {
  await new Promise((resolve,reject)=>{
    const tar=spawn("tar",["-czf",archive,"-C",stage,"."],{stdio:["ignore","ignore","pipe"]});
    let stderr="";
    tar.stderr.on("data",b=>{if(stderr.length<2000) stderr+=b.toString();});
    tar.once("error",err=>reject(Error("Cannot run tar: "+err.message)));
    tar.once("exit",(code,signal)=>code===0?resolve():reject(Error("Archive creation failed ("+(signal||code)+"): "+stderr.slice(0,2000))));
  });
  const hash=crypto.createHash("md5");
  for await(const chunk of fs.createReadStream(archive)) hash.update(chunk);
  return {size:(await fsp.stat(archive)).size,hash:hash.digest("hex")};
}

function createBackupService(env=process.env) {
  const state={enabled:false,status:"Disabled",lastSuccess:null,nextBackup:null,retained:null,keep:null};
  let cfg, timer, stopped=false, running=false, retryAt=0;
  const log=msg=>console.log("[Backup] "+msg);
  try { cfg=getConfig(env); }
  catch(err) { state.status="Configuration required";log(err.message); }
  if(!cfg) return {start(){},stop(){},status:()=>({...state})};
  state.enabled=true;state.keep=cfg.keep;state.status="Waiting";
  const remote=drive(cfg);
  async function tick() {
    if(stopped||running||Date.now()<retryAt) return;
    running=true;
    let tmp;
    try {
      const folderId=await remote.folder();
      const history=await remote.files(folderId);
      const latest=history.filter(f=>f.md5Checksum&&Number(f.size)>0).sort((a,b)=>Date.parse(b.createdTime)-Date.parse(a.createdTime))[0];
      if(latest) {state.lastSuccess=latest.createdTime;state.nextBackup=new Date(Date.parse(latest.createdTime)+PERIOD).toISOString();}
      state.retained=history.length;
      if(latest && Date.now()<Date.parse(latest.createdTime)+PERIOD) {state.status="Waiting";return;}
      state.status="Downloading world";log("Starting "+cfg.job);
      await fsp.mkdir(cfg.tempDir,{recursive:true});
      tmp=await fsp.mkdtemp(path.join(cfg.tempDir,"unnamed-backup-"));
      const stage=path.join(tmp,"worlds");await fsp.mkdir(stage,{mode:0o700});
      await copyWorld(cfg,stage,log);
      if(stopped) return;
      state.status="Compressing";
      const archive=path.join(tmp,"backup.tar.gz");
      const {size,hash}=await makeArchive(stage,archive);
      if(size<=0) throw Error("Empty archive");
      await fsp.rm(stage,{recursive:true,force:true});
      if(stopped) return;
      state.status="Uploading to Google Drive";
      const uploaded=await remote.upload(archive,folderId,hash,size);
      state.lastSuccess=uploaded.createdTime||new Date().toISOString();
      state.nextBackup=new Date(Date.parse(state.lastSuccess)+PERIOD).toISOString();
      state.status="Verified; rotating old backups";
      state.retained=(await remote.prune(folderId)).length;
      state.status="Waiting";
      log("Verified "+size+" bytes; "+state.retained+" backup(s) retained");
    } catch(err) {
      state.status="Failed; retry in 15 minutes";
      retryAt=Date.now()+RETRY;state.nextBackup=new Date(retryAt).toISOString();
      log("Backup failed: "+err.message);
    } finally {
      if(tmp) await fsp.rm(tmp,{recursive:true,force:true}).catch(err=>log("Temporary cleanup failed: "+err.message));
      running=false;
    }
  }
  return {start(){if(timer||stopped)return;log("Enabled: every 3 hours, "+cfg.keep+" copies");timer=setInterval(()=>void tick(),60000);void tick();},stop(){stopped=true;clearInterval(timer);},status:()=>({...state})};
}
module.exports={createBackupService,getConfig,oldBackups};
