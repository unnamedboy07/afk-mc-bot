"use strict";
console.log("[Startup] Node " + process.version);
// Temporary protocol dependency diagnostic; does not block bot startup.
require("node:child_process").execFile(
  "npm",
  ["list", "mineflayer", "minecraft-protocol", "minecraft-data", "protodef"],
  { cwd: __dirname, timeout: 15000, maxBuffer: 256 * 1024 },
  (err, stdout, stderr) => {
    console.log("[DependencyCheck] Installed Minecraft protocol dependencies:");
    if (stdout.trim()) console.log(stdout.trim());
    if (err) console.warn("[DependencyCheck] npm list exited with code " + (err.code ?? "unknown"));
    if (stderr.trim()) console.warn(stderr.trim());
    console.log("[DependencyCheck] Finished.");
  }
);
process.on("uncaughtExceptionMonitor", (err, origin) => {
  console.error("[Fatal " + origin + "]", err.stack || err);
});
const express = require("express");
const readline = require("readline");
const { getServerConfigs, getPrivateBotConfig } = require("./server-config");
const { mountPrivatePanel } = require("./private-panel");
const { createSession } = require("./session");
const settings = require("./settings.json");
const backup = process.env.BACKUP_SOURCE_MODE==="direct"?require("./direct-monitor").createDirectMonitor():require("./backup").createBackupService();

const sessions = getServerConfigs(settings).map(({id, config}) => createSession(config, id));
let privateSession = null;
try {
  const entry = getPrivateBotConfig(settings);
  if (entry) {
    const match = sessions.some(s => { const d = s.status(); return d.id === entry.id || (d.host.toLowerCase() === entry.config.server.ip.toLowerCase() && d.port === entry.config.server.port && d.username.toLowerCase() === entry.config["bot-account"].username.toLowerCase()); });
    if (match) throw new Error("Duplicate private bot configuration");
    privateSession = createSession(entry.config, entry.id);
  }
} catch (_) {
  console.warn("[Startup] Private bot configuration invalid; public bots will continue.");
}
const allSessions = privateSession ? [...sessions, privateSession] : sessions;
const app = express();
const { mountMuseumStudio } = require("./museum-relay");
if (mountMuseumStudio(app)) console.log("[Museum] Private Studio enabled.");
app.use(express.json());
mountPrivatePanel(app, privateSession, process.env.PRIVATE_BOT_TOKEN);
const {createAI,mountAI}=require("./ai");
mountAI(app,createAI({sessions,backup}));
const {createFullBackup,mountFullBackup}=require("./full-backup");
const fullBackup=createFullBackup();
mountFullBackup(app,fullBackup);
const {createManualWorldUpload,mountManualWorldUpload}=require('./manual-world-upload');
const manualWorldUpload=createManualWorldUpload();
mountManualWorldUpload(app,manualWorldUpload);
manualWorldUpload.publishExisting().catch(e=>console.warn('[ManualWorldUpload] Existing PC ZIP publication failed:',e.message));
if(fullBackup.configurationError)console.warn("[FullBackup] "+fullBackup.configurationError);
// Public informational pages for OAuth branding; no bot controls or credentials.
const informationPages = {
  "/about": ["Konoha SMP Backup", '<p>Konoha SMP Backup (UNNAMED AFK MC Bot) is a privately operated Minecraft Java server utility. Its optional backup feature copies selected server world files over SFTP, compresses them, and saves verified archives in the operator\'s Google Drive. The operator can configure automatic rotation of old backups.</p><p>Source code: <a href="https://github.com/unnamedboy07/afk-mc-bot">UNNAMED AFK MC Bot</a>.</p>'],
  "/privacy": ["Privacy policy", '<p>Effective December 9, 2026.</p><h2>Data accessed and purpose</h2><p>The optional Google Drive integration uses OAuth with the drive.file scope to create and locate its backup folder, upload Minecraft world archives, check archive metadata and checksums, and delete older archives managed by the application. World archives may contain player identifiers, inventory and gameplay data stored by Minecraft. An optional operator-only full server backup includes readable server files, plugin databases, credentials and configuration in a separate private Drive folder. The operator creates the archive manually in the Minecraft server root. The application uploads that existing archive directly from the Minecraft host, without compression or deletion. The operator can also upload a local world ZIP from a computer to a dedicated Google Drive folder, with chunked transfer and checksum verification. Only verified PC-uploaded world ZIPs are made available to anyone with their download links unless public PC sharing is disabled. The folder itself and plugin backups are not made public by this feature. Private archives are retained until manually deleted.</p><h2>Storage and sharing</h2><p>Google OAuth credentials and SFTP credentials are configured as private deployment environment variables. The application temporarily processes archives on its hosting service and uploads them to the authorized Google account. It does not intentionally sell Google user data, use it for advertising, or transfer it to third parties other than the services required to perform the requested backup. The hosting provider and Google process data to provide their respective services.</p><h2>Retention and deletion</h2><p>Automatic world uploads use completed ZIP snapshots; manual full backups upload an operator-created archive from the Minecraft host. Verified automatic world archives are retained according to the configured rotation count (six by default); private manual full server archives are not automatically deleted. Failed or unverified archives may require manual cleanup. The operator may disable backups, remove credentials, revoke authorization in Google Account settings, and delete backup files from Google Drive.</p><h2>Google API data</h2><p>Use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including its Limited Use requirements.</p><h2>Contact</h2><p>Contact the maintainer through the <a href="https://github.com/unnamedboy07/afk-mc-bot">project repository</a>. Do not publish credentials or private world data in public issues.</p>'],
  "/terms": ["Terms of use", '<p>This privately operated utility is provided as-is under its MIT license. Use it only with servers and Google accounts you are authorized to access. The operator is responsible for credential security, storage limits, compliance with hosting policies and testing backup restoration. A live SFTP copy may not represent a consistent Minecraft snapshot; uninterrupted backup operation and recoverability are not guaranteed.</p><p>See the <a href="/privacy">privacy policy</a> for data handling and deletion.</p>']
};
for (const [url, [title, body]] of Object.entries(informationPages)) {
  app.get(url, (req, res) => res.type("html").send('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+title+' | UNNAMED</title><style>body{font:16px/1.7 system-ui,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:40px 20px}main{max-width:760px;margin:auto}a{color:#79c0ff}nav{display:flex;gap:20px;flex-wrap:wrap;margin-top:32px}h1,h2{line-height:1.3}</style><main><h1>'+title+'</h1>'+body+'<nav><a href="/about">Homepage</a><a href="/privacy">Privacy policy</a><a href="/terms">Terms of use</a></nav></main></html>'));
}
// Listing is explicitly opt-in through BACKUP_DOWNLOAD_URL and independent of BACKUP_ENABLED.
// Never proxy private files through the application's OAuth credentials.
function parseDownloadLink(raw) {
  if(!raw)return null;
  try {
    const url=new URL(raw.trim());
    if(url.origin!=="https://drive.google.com"||url.username||url.password)return null;
    const folder=/^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
    const file=/^\/file\/d\/([A-Za-z0-9_-]+)(?:\/(?:view|preview|edit))?\/?$/.exec(url.pathname);
    const id=folder?folder[1]:file?file[1]:["/open","/uc"].includes(url.pathname)?url.searchParams.get("id"):null;
    if(!id||! /^[A-Za-z0-9_-]+$/.test(id))return null;
    return {kind:folder?"folder":"file",id,resourceKey:url.searchParams.get("resourcekey")};
  }catch(_){return null;}
}
function fileDownloadUrl(id,resourceKey) {
  const url=new URL("https://drive.google.com/uc");
  url.searchParams.set("export","download");url.searchParams.set("id",id);
  if(resourceKey)url.searchParams.set("resourcekey",resourceKey);
  return url.toString();
}
// Older archives encode upload-session initiation in the filename, not backup start.
function archiveTiming(file) {
  function iso(value){
    if(typeof value!=="string"||!value)return null;
    const ms=Date.parse(value);
    return Number.isFinite(ms)?new Date(ms).toISOString():null;
  }
  const props=file.appProperties||{};
  const driveCreatedAt=iso(file.createdTime);
  const completedAt=iso(props.backupCompletedAt);
  const end=completedAt||driveCreatedAt;
  const validBeforeEnd=value=>{
    const time=iso(value);
    return time&&end&&Date.parse(time)<=Date.parse(end)?time:null;
  };
  const startedAt=validBeforeEnd(props.backupStartedAt);
  const stamp=/-([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2})-([0-9]{2})-([0-9]{2})-([0-9]{3})Z\.tar\.gz$/.exec(file.name||"");
  const filenameTime=stamp?stamp[1]+":"+stamp[2]+":"+stamp[3]+"."+stamp[4]+"Z":null;
  const uploadStartedAt=validBeforeEnd(props.backupUploadStartedAt)||validBeforeEnd(filenameTime);
  const seconds=(start,finish)=>start&&finish?Math.floor((Date.parse(finish)-Date.parse(start))/1000):null;
  return {startedAt,completedAt,driveCreatedAt,uploadStartedAt,sourceArchiveName:props.sourceArchiveName||null,sourceArchiveModifiedAt:iso(props.sourceArchiveModifiedAt),sourceKind:props.backupFormat==="zip-v1"?"zip":"world",
    durationSeconds:startedAt&&completedAt?seconds(startedAt,completedAt):null,
    uploadElapsedSeconds:uploadStartedAt?seconds(uploadStartedAt,end):null};
}
function publicArchives(files) {
  const verified=files.filter(f=>/^[A-Za-z0-9_-]+$/.test(f.id||"")&&typeof f.name==="string"&&(/\.(?:tar\.gz|zip)$/i.test(f.name))&&Number.isSafeInteger(Number(f.size))&&Number(f.size)>0&&Number.isFinite(Date.parse(f.createdTime))&&/^[a-f0-9]{32}$/i.test(f.md5Checksum||""));
  const visible=verified.filter(f=>Array.isArray(f.permissions)&&f.permissions.some(p=>p.type==="anyone"&&["reader","commenter","writer"].includes(p.role))&&f.copyRequiresWriterPermission!==true&&f.downloadRestrictions?.effectiveDownloadRestrictionWithContext?.restrictedForReaders!==true&&f.capabilities?.canDownload!==false);
  visible.sort((a,b)=>Date.parse(b.createdTime)-Date.parse(a.createdTime)||b.id.localeCompare(a.id));
  return {files:visible.map(f=>({name:f.name,size:Number(f.size),createdTime:f.createdTime,...archiveTiming(f),url:fileDownloadUrl(f.id,f.resourceKey)})),privateCount:verified.length-visible.length};
}
function createDownloadCatalog(env,makeDrive=require("./backup").drive,now=Date.now) {
  const link=parseDownloadLink(env.BACKUP_DOWNLOAD_URL);
  const job=env.BACKUP_JOB_ID||"konoha-world";
  const oauth=Boolean(env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET&&env.GOOGLE_REFRESH_TOKEN);
  const config={clientId:env.GOOGLE_CLIENT_ID,clientSecret:env.GOOGLE_CLIENT_SECRET,refreshToken:env.GOOGLE_REFRESH_TOKEN};
  const ready=link?.kind==="folder"&&/^[a-zA-Z0-9_-]{1,50}$/.test(job)&&oauth;
  const drive=ready?makeDrive({job,...config}):null;
  const manualReady=env.MANUAL_WORLD_PUBLIC!=="false"&&(env.FULL_BACKUP_TOKEN||"").length>=32&&/^[a-zA-Z0-9_-]{1,43}$/.test(job)&&oauth;
  const manual=manualReady?makeDrive({job:"manual-"+job,...config,manualWorld:true}):null;
  const configured=Boolean(link||manual);
  let cached=null,expires=0,inflight=null;
  async function list(){
    if(cached&&now()<expires)return cached;
    if(inflight)return inflight;
    inflight=(async()=>{
      let auto={files:[],privateCount:0},pc={files:[],privateCount:0},issues=[];
      if(link?.kind==="file")auto.files=[{name:"World backup",size:null,createdTime:null,url:fileDownloadUrl(link.id,link.resourceKey)}];
      if(link?.kind==="folder"){
        try{if(!drive)throw Error("Drive unavailable");auto=publicArchives(await drive.files(link.id,"id,name,createdTime,size,md5Checksum,appProperties,resourceKey,permissions(type,role),copyRequiresWriterPermission,downloadRestrictions(effectiveDownloadRestrictionWithContext(restrictedForReaders)),capabilities(canDownload)"));}
        catch(e){issues.push(e);}
      }
      if(manual){
        try{pc=publicArchives(await manual.manualWorldFiles());pc.files=pc.files.map(f=>({...f,name:f.sourceArchiveName||f.name}));}
        catch(e){issues.push(e);}
      }
      if(issues.length&&(!auto.files.length&&!pc.files.length))throw issues[0];
      const files=[...auto.files,...pc.files].sort((a,b)=>(Date.parse(b.createdTime)||0)-(Date.parse(a.createdTime)||0));
      cached={configured,mode:manual?"folder":link?.kind||"none",files,privateCount:auto.privateCount+pc.privateCount};
      expires=now()+30000;return cached;
    })();
    try{return await inflight;}finally{inflight=null;}
  }
  return {configured,mode:manual?"folder":link?.kind||"none",list};
}
const downloads=createDownloadCatalog(process.env);
if(process.env.BACKUP_DOWNLOAD_URL&&!downloads.configured)console.warn("[Download] BACKUP_DOWNLOAD_URL must be an HTTPS Google Drive folder or file share link");
app.get("/api/backup/downloads",async(req,res)=>{
  res.set("Cache-Control","no-store");
  try{return res.json(await downloads.list());}
  catch(err){console.warn("[Download] Backup listing unavailable: "+err.message);return res.status(503).json({configured:downloads.configured,mode:downloads.mode,files:[],error:"Google Drive listing unavailable. Check OAuth credentials and folder access."});}
});
app.get("/download-world",async(req,res)=>{
  res.set("Cache-Control","no-store");
  try{
    const result=await downloads.list();
    if(!result.files.length)return res.status(404).type("text").send("No publicly downloadable verified world backup is available.");
    return res.redirect(302,result.files[0].url);
  }catch(_){return res.status(503).type("text").send("World backup listing is temporarily unavailable.");}
});

app.get("/ping", (req, res) => res.send("pong"));
app.get("/api/backup", (req, res) => res.set("Cache-Control","no-store").json(backup.status()));
// Public, rate-limited check for a new completed ZIP. The backup service
// enforces single-flight, completion checks and source archive deduplication.
app.post("/api/backup/force",async(req,res)=>{
  res.set("Cache-Control","no-store");
  if(!req.is("application/json"))return res.status(415).json({message:"JSON request required."});
  const result=await backup.forceUpload();
  return res.status(result.accepted?202:result.code==="cooldown"?429:409).json(result);
});
app.get("/api/servers", (req, res) => res.json(sessions.map(s => s.status())));
const escape = value => String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function overview(req, res) {
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>UNNAMED AFK MC Bot</title><style>
  *{box-sizing:border-box}body{font:15px system-ui,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:32px 20px}main{max-width:850px;margin:auto}h1{margin-bottom:5px}p{color:#8b949e}#servers{display:grid;grid-template-columns:repeat(auto-fit,minmax(245px,1fr));gap:14px;margin:26px 0}.card{border:1px solid #30363d;border-radius:12px;background:#161b22;padding:20px}.card h2{font-size:19px;margin:0 0 8px}.status{font-weight:700}.online{color:#3fb950}.offline{color:#f85149}.controls{display:flex;gap:10px;flex-wrap:wrap}a,button{font:inherit;color:#c9d1d9;border:1px solid #30363d;border-radius:8px;background:#21262d;padding:9px 12px;text-decoration:none;cursor:pointer}button:hover,a:hover{background:#30363d}button:disabled{opacity:.45;cursor:default}small{color:#8b949e}.backup-head{display:flex;justify-content:space-between;align-items:center;gap:12px}.backup-meter{width:100%;height:12px;accent-color:#58a6ff}.backup-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:16px 12px;margin:18px 0}.backup-grid small{display:block;margin-bottom:4px}.backup-grid strong{font-size:16px;font-variant-numeric:tabular-nums}.backup-label{display:flex;justify-content:space-between;gap:12px;margin-top:12px}#backup-progress[hidden]{display:none}.download-action{display:inline-flex;align-items:center;gap:8px;background:#238636;color:white;border-color:#2ea043;font-weight:600}.download-action:hover{background:#2ea043}.download-note{margin:8px 0 0;font-size:13px}.force-form{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:14px}.force-form input{font:inherit;color:#e6edf3;background:#0d1117;border:1px solid #30363d;border-radius:8px;padding:9px 12px;min-width:0;flex:1}.force-form button{background:#1f6feb;border-color:#388bfd;color:white;font-weight:600}.force-form button:hover:not(:disabled){background:#388bfd}.force-message{font-size:13px;margin:7px 0 0;overflow-wrap:anywhere}.download-list{margin-top:16px;border-top:1px solid #30363d;padding-top:14px}.download-list h3{margin:0 0 8px;font-size:16px}.download-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 0;border-bottom:1px solid #30363d}.download-row:last-child{border-bottom:0}.download-row strong{overflow-wrap:anywhere}.download-meta{display:block;margin-top:5px;line-height:1.55}.download-timing{display:block;margin-top:4px;color:#c9d1d9;font-size:13px;font-variant-numeric:tabular-nums}.download-timing b{font-weight:600}.download-latest{display:inline-block;margin-left:8px;color:#3fb950;font-size:12px;font-weight:600}.download-actions{flex-shrink:0}@media(max-width:550px){.download-row{align-items:flex-start;flex-direction:column}.download-actions{width:100%}}</style></head><body><main><header><h1>UNNAMED AFK MC Bot</h1><p>Multi-server control panel &middot; <span id="count">Connecting...</span></p></header><div id="servers">${sessions.map(s=>{const d=s.status();return '<section class="card" id="card-'+d.id+'"><h2>'+escape(d.name)+'</h2><p>'+escape(d.host)+':'+d.port+' &middot; '+escape(d.username)+'</p><p class="status offline">Connecting...</p><p class="details"></p><div class="controls"><button data-action="start">Start</button><button data-action="stop">Stop</button><a href="/servers/'+d.id+'/">Dashboard</a><a href="/servers/'+d.id+'/logs">Logs</a></div></section>'}).join("")}</div><section class="card"><div class="backup-head"><h2>World backups</h2><small>${backup.status().enabled?(backup.status().sourceMode==="direct"?"Direct upload · MCServerHost → Drive":backup.status().sourceMode==="zip"?"DriveBackupV2 · watching every minute":"Automatic · every 3 hours"):"Automatic backups disabled"}</small></div><p id="backup-status" role="status">Loading backup status...</p><div id="backup-progress" hidden>
  <div class="backup-label"><small id="backup-source-label">World processed</small><strong id="backup-source-percent"></strong></div><progress class="backup-meter" id="backup-source-meter" max="100" aria-label="World processing progress"></progress>
  <div class="backup-label"><small>Google Drive upload</small><strong id="backup-upload-percent"></strong></div><progress class="backup-meter" id="backup-upload-meter" max="100" aria-label="Google Drive upload progress"></progress>
  <div class="backup-grid"><div><small id="backup-read-label">World read</small><strong id="backup-read">—</strong></div><div><small id="backup-remaining-label">World remaining</small><strong id="backup-remaining">—</strong></div><div><small id="backup-speed-label">Read speed (avg.)</small><strong id="backup-read-speed">—</strong></div><div><small>Uploaded to Drive</small><strong id="backup-uploaded">—</strong></div><div><small>Upload speed (avg.)</small><strong id="backup-upload-speed">—</strong></div><div><small>Upload remaining</small><strong id="backup-upload-left">—</strong></div><div><small id="backup-eta-label">World ETA (est.)</small><strong id="backup-eta">—</strong></div><div><small>Upload ETA (est.)</small><strong id="backup-upload-eta">—</strong></div><div><small>Elapsed</small><strong id="backup-elapsed">—</strong></div><div><small>Files read</small><strong id="backup-files">—</strong></div></div>
  <small id="backup-note"></small></div><p id="backup-detail"></p><form class="force-form" id="force-upload-form"><button type="submit" id="force-upload-button" disabled>Force Upload Now</button></form><p class="force-message" id="force-upload-message" role="status"></p><p class="force-message" id="force-upload-result" role="status"></p><p><a class="download-action" href="/manual-world-upload">Upload ZIP from PC</a></p><div class="download-list"><h3>Download backups</h3><p id="download-status" class="download-note" role="status">Loading shared backups...</p><div id="download-list"></div></div></section><section class="card" style="margin:20px 0"><div class="backup-head"><h2>Full server backup</h2><small>Manual · private</small></div><p>Back up worlds, plugins, authentication data and configuration before maintenance. Upload your manually created root ZIP or TAR.GZ directly from Minecraft host.</p><a href="/full-backup">Open private full backup</a></section><section class="card" style="margin:20px 0"><div class="backup-head"><h2>UNNAMED AI</h2><small>Private · on demand</small></div><p>Diagnose bot connections, review status and ask for help using configured AI providers.</p><a href="/ai">Open AI assistant</a></section><small>Each server runs independently. Bot status refreshes every 5 seconds; backup progress every 2 seconds.</small><p id="notice" role="status"></p></main><script>
  async function refresh(){try{const response=await fetch('/api/servers');if(!response.ok)throw Error('Status unavailable');const data=await response.json();document.getElementById('count').textContent=data.filter(s=>s.connected).length+' / '+data.length+' connected';for(const s of data){const card=document.getElementById('card-'+s.id);const status=card.querySelector('.status');status.textContent=s.connected?'Connected':s.running?'Disconnected / connecting':'Stopped';status.className='status '+(s.connected?'online':'offline');card.querySelector('.details').textContent='Reconnect attempts: '+s.reconnectAttempts;card.querySelector('[data-action=start]').disabled=s.running;card.querySelector('[data-action=stop]').disabled=!s.running;}}catch(e){document.getElementById('count').textContent='Status unavailable';}}
  document.getElementById('servers').addEventListener('click',async e=>{const action=e.target.dataset.action;if(!action)return;const id=e.target.closest('.card').id.slice(5);try{e.target.disabled=true;const res=await fetch('/servers/'+id+'/'+action,{method:'POST'});const data=await res.json();document.getElementById('notice').textContent=data.msg|| (data.success?'Updated':'Request failed');}catch(err){document.getElementById('notice').textContent=err.message;}finally{await refresh();}});
  const el=id=>document.getElementById(id);
  const fmtBytes=n=>{if(n==null||!Number.isFinite(n))return '—';const units=['B','KiB','MiB','GiB','TiB'];let k=0;while(n>=1024&&k<units.length-1){n/=1024;k++;}return n.toFixed(k?2:0)+' '+units[k];};
  const fmtTime=n=>{if(n==null||!Number.isFinite(n))return '—';n=Math.max(0,Math.round(n));return (n>=3600?Math.floor(n/3600)+'h ':'')+(n>=60?Math.floor(n%3600/60)+'m ':'')+n%60+'s';};
  function setMeter(meter,label,value){if(value==null){el(meter).removeAttribute('value');el(label).textContent='Calculating…';}else{el(meter).value=value;el(label).textContent=value.toFixed(1)+'%';}}
  let forceSubmitting=false,forceReady=false;
  const forceForm=el('force-upload-form');
  function updateForceButton(){if(forceForm)el('force-upload-button').disabled=forceSubmitting||!forceReady;}
  if(forceForm)forceForm.addEventListener('submit',async e=>{
    e.preventDefault();
    if(forceSubmitting||!forceReady)return;
    forceSubmitting=true;updateForceButton();
    try{
      const r=await fetch('/api/backup/force',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',cache:'no-store'});
      const data=await r.json();
      el('force-upload-message').textContent=data.message||'Request unavailable.';
      if(r.ok){forceReady=false;el('force-upload-result').textContent='Checking for a completed ZIP…';}
    }catch(_){el('force-upload-message').textContent='Could not contact the backup service.';}
    finally{forceSubmitting=false;updateForceButton();void refreshBackup();}
  });
  let backupRefreshing=false;
  async function refreshBackup(){
    if(backupRefreshing)return;backupRefreshing=true;
    try{
      const r=await fetch('/api/backup',{cache:'no-store'});if(!r.ok)throw Error('Status unavailable');
      const b=await r.json(),p=b.progress;
      el('backup-status').textContent=b.status;
      forceReady=Boolean(b.enabled&&(b.sourceMode==='zip'||(b.sourceMode==='direct'&&b.directConnected))&&!b.running);updateForceButton();
      if(forceForm&&b.lastManualCheck)el('force-upload-result').textContent=new Date(b.lastManualCheck.at).toLocaleTimeString()+' — '+b.lastManualCheck.status;
      el('backup-detail').textContent='Last: '+(b.lastSuccess?new Date(b.lastSuccess).toLocaleString():'—')+' | Next: '+(b.nextBackup?new Date(b.nextBackup).toLocaleString():'—')+' | Retained: '+(b.retained??'—')+'/'+(b.keep??'—')+' | Last archive: '+fmtBytes(b.lastBytes);
      el('backup-progress').hidden=!p;
      if(p){
        const direct=p.sourceKind==='direct',zip=p.sourceKind==='zip'||direct;
        el('backup-source-label').textContent=direct?'ZIP acknowledged by Drive':zip?'ZIP processed':'World processed';
        el('backup-read-label').textContent=direct?'ZIP acknowledged':zip?'ZIP read':'World read';
        el('backup-speed-label').textContent=direct?'Transfer speed (avg.)':'Read speed (avg.)';
        el('backup-remaining-label').textContent=zip?'ZIP remaining':'World remaining';
        el('backup-eta-label').textContent=direct?'Transfer ETA (est.)':zip?'ZIP read ETA (est.)':'World ETA (est.)';
        setMeter('backup-source-meter','backup-source-percent',p.sourcePercent);
        setMeter('backup-upload-meter','backup-upload-percent',p.uploadPercent);
        el('backup-read').textContent=fmtBytes(p.sourceBytes)+' / '+fmtBytes(p.sourceTotalBytes);
        el('backup-remaining').textContent=fmtBytes(p.sourceRemainingBytes);
        el('backup-read-speed').textContent=fmtBytes(p.sourceSpeedBytesPerSecond)+'/s';
        el('backup-uploaded').textContent=fmtBytes(p.uploadedBytes)+' / '+fmtBytes(p.uploadTotalBytes);
        el('backup-upload-speed').textContent=fmtBytes(p.uploadSpeedBytesPerSecond)+'/s';
        el('backup-upload-left').textContent=fmtBytes(p.uploadRemainingBytes);
        el('backup-eta').textContent=fmtTime(p.sourceEtaSeconds);
        el('backup-upload-eta').textContent=fmtTime(p.uploadEtaSeconds);
        el('backup-elapsed').textContent=fmtTime(p.elapsedSeconds);
        el('backup-files').textContent=p.filesTotal==null?p.filesScanned+' found':p.filesDone+' / '+p.filesTotal;
        el('backup-note').textContent=direct?'Direct upload from the Minecraft host. Both bars reflect bytes acknowledged by Google Drive; status updates are relayed through Drive metadata.':zip?'Streaming a completed local ZIP without recompression. Upload progress counts bytes acknowledged by Google Drive.':p.uploadTotalBytes==null?'Streaming compression: final upload size is unknown until the world has been processed. World ETA is approximate, not the full backup completion time.':'Upload progress reflects bytes acknowledged by Google Drive. A backup is complete only after checksum verification.';
      }
    }catch(e){forceReady=false;updateForceButton();el('backup-status').textContent='Status unavailable';el('backup-progress').hidden=true;}finally{backupRefreshing=false;}
  }

  let downloadsRefreshing=false;
  async function refreshDownloads(){
    if(downloadsRefreshing)return;downloadsRefreshing=true;
    const list=el('download-list'),status=el('download-status');
    try{
      const r=await fetch('/api/backup/downloads',{cache:'no-store'});
      const data=await r.json();
      if(!r.ok)throw Error(data.error||'Download list unavailable');
      const rows=[];
      for(const [index,file] of data.files.entries()){
        const row=document.createElement('div');row.className='download-row';
        const info=document.createElement('div');
        const name=document.createElement('strong');name.textContent=file.name;info.append(name);
        if(index===0&&data.mode==='folder'){const latest=document.createElement('span');latest.className='download-latest';latest.textContent='Latest';info.append(latest);}
        const meta=document.createElement('small');meta.className='download-meta';
        const when=value=>value?new Date(value).toLocaleString():'Not recorded';
        meta.textContent=file.size==null?'':fmtBytes(file.size);
        info.append(meta);
        function timingLine(label,value){const line=document.createElement('small');line.className='download-timing';const key=document.createElement('b');key.textContent=label+': ';line.append(key,document.createTextNode(value));info.append(line);}
        if(data.mode==='folder'){
          if(file.sourceKind==='zip'&&file.sourceArchiveModifiedAt)timingLine('Local ZIP modified',when(file.sourceArchiveModifiedAt));
          timingLine(file.sourceKind==='zip'?'Transfer started':'Started',when(file.startedAt));
          if(file.completedAt)timingLine('Completed',when(file.completedAt));
          else timingLine('Drive recorded',when(file.driveCreatedAt||file.createdTime));
          if(file.durationSeconds!=null)timingLine(file.sourceKind==='zip'?'Transfer duration':'Total duration',fmtTime(file.durationSeconds));
          else {
            if(file.uploadStartedAt)timingLine('Upload session started',when(file.uploadStartedAt));
            if(file.uploadElapsedSeconds!=null)timingLine('Upload session elapsed (approx.)',fmtTime(file.uploadElapsedSeconds));
            timingLine('Total duration','Not recorded for this backup');
          }
        }
        const action=document.createElement('a');action.className='download-action download-actions';action.textContent='↓ Download world';action.href=file.url;action.target='_blank';action.rel='noopener noreferrer';
        row.append(info,action);rows.push(row);
      }
      list.replaceChildren(...rows);
      if(!data.configured)status.textContent='World download link not configured.';
      else if(data.mode==='file')status.textContent='Shared archive on Google Drive.';
      else status.textContent=data.files.length+' shared verified backup'+(data.files.length===1?'':'s')+' available'+(data.privateCount?'. '+data.privateCount+' backup'+(data.privateCount===1?' requires':'s require')+' public download permission in Drive.':'.');
      if(!data.files.length&&data.configured&&!data.privateCount)status.textContent='No verified backups available yet.';
    }catch(err){list.replaceChildren();status.textContent=err.message||'Download list unavailable';}
    finally{downloadsRefreshing=false;}
  }
  refresh();refreshBackup();refreshDownloads();setInterval(refresh,5000);setInterval(refreshBackup,2000);setInterval(refreshDownloads,30000);
  </script></body></html>`);
}
app.get("/all", overview);
if (sessions.length > 1) app.get("/", overview);
for (const session of sessions) {
  app.use("/servers/" + session.status().id, session.router);
}
// Preserve original endpoints for the first configured server.
app.use("/", sessions[0].router);

const rawPort = process.env.PORT || process.env.SERVER_PORT || "5000";
const port = Number(rawPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Invalid HTTP port: " + rawPort);
}
console.log("[Startup] Configured " + sessions.length + " Minecraft sessions; HTTP port " + port);
const httpServer = app.listen(port, "0.0.0.0", () => {
  console.log("[Panel] Listening on port " + port);
  backup.start();
  for (const session of allSessions) {
    try {
      console.log("[Startup] Starting " + session.status().id);
      session.start();
    } catch (err) {
      console.error("[Startup] Session " + session.status().id + " failed:", err.stack || err);
      try { session.stop(); } catch (_) {}
    }
  }
});
httpServer.on("error", err => {
  console.error("[Panel] Failed to listen on port " + port + ":", err.stack || err);
  process.exitCode = 1;
  shutdown(1);
});

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
rl.on("line", line => {
  const trimmed = line.trim();
  if (trimmed === "servers") return console.table(allSessions.map(s => s.status()));
  if (trimmed === "backup now") return Promise.resolve(backup.forceUpload()).then(result=>console.log("[Backup] "+result.message)).catch(()=>console.log("[Backup] Manual check failed."));
  const match = /^@([^ ]+)\s+(.+)$/.exec(trimmed);
  if (match) {
    const session = allSessions.find(s => s.status().id === match[1]);
    if (!session) return console.log("Unknown server: " + match[1]);
    session.handleLine(match[2]);
  } else if (sessions.length === 1) sessions[0].handleLine(trimmed);
  else console.log("Use @<server-id> <command>, servers or backup now.");
});
let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  backup.stop();
  for (const session of allSessions) session.stop();
  rl.close();
  httpServer.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 5000).unref();
}
process.once("SIGINT", () => shutdown());
process.once("SIGTERM", () => shutdown());
