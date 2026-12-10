"use strict";
const crypto=require("node:crypto");
const {drive}=require("./backup");
function createFullBackup(env=process.env,deps={}) {
  const token=env.FULL_BACKUP_TOKEN||"";
  let cfg=null, configurationError="";
  if(env.FULL_BACKUP_ENABLED==="true"){
    try{
      if(token.length<32)throw Error("Set FULL_BACKUP_TOKEN to a random secret of at least 32 characters");
      if(env.BACKUP_ENABLED==="true"||env.BACKUP_SOURCE_MODE!=="direct")throw Error("Full backup requires BACKUP_SOURCE_MODE=direct and BACKUP_ENABLED=false");
      for(const k of ["GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET","GOOGLE_REFRESH_TOKEN"])if(!env[k])throw Error("Missing "+k);
      const job="full-"+(env.BACKUP_JOB_ID||"konoha-world");
      if(!/^[A-Za-z0-9_-]{1,50}$/.test(job))throw Error("Invalid backup job ID");
      cfg={job,clientId:env.GOOGLE_CLIENT_ID,clientSecret:env.GOOGLE_CLIENT_SECRET,refreshToken:env.GOOGLE_REFRESH_TOKEN};
    }catch(e){configurationError=e.message;}
  }
  const remote=cfg?(deps.drive||drive)(cfg):null,now=deps.now||Date.now;
  let cache=null,fetched=0,inflight=null,submitting=false,localRequest="",lastSubmit=0;
  const numeric=v=>Number.isFinite(Number(v))?Math.max(0,Number(v)):0;
  function authorized(value){
    if(!cfg||typeof value!=="string"||!value.startsWith("Bearer "))return false;
    const hash=v=>crypto.createHash("sha256").update(v).digest();
    return crypto.timingSafeEqual(hash(value.slice(7)),hash(token));
  }
  async function read(force=false){
    if(!force&&cache&&now()-fetched<5000)return cache;
    if(inflight)return inflight;
    inflight=(async()=>{try{cache=await remote.fullDirectStatus();fetched=now();return cache;}finally{inflight=null;}})();
    return inflight;
  }
  function render(row,ignoreSubmitting=false){
    if(!row)return {configured:true,running:false,ready:false,status:"Waiting for UNNAMEDDirectBackup 1.2.0 on Minecraft",progress:null,last:null};
    const p=row.appProperties||{};
    if(p.fullMode!=="root-archive-v1")return {configured:true,running:false,ready:false,status:"Update Minecraft plugin to 1.2.0 for root archive upload",progress:null,last:null};
    const age=now()-numeric(p.updatedAt),fresh=numeric(p.updatedAt)>0&&age<180000;
    const pending=!!p.request&&p.request!==p.seen&&now()-numeric(String(p.request).split("-")[0])<3600000;
    const active=p.result==="RUNNING";
    const running=pending||active||(!ignoreSubmitting&&submitting)||(localRequest&&p.request!==localRequest&&now()-lastSubmit<15000);
    const total=numeric(p.total),readBytes=numeric(p.read),rawTotal=numeric(p.rawTotal),sent=numeric(p.sent);
    const checking=p.phase==="CHECKING", verifying=p.phase==="VERIFYING";
    let message=pending?"Queued on Minecraft host":active?(checking?"Checking existing root archive":verifying?"Verifying Google Drive checksum":"Uploading directly to Google Drive"):p.result==="SUCCESS"?"Verified full server backup complete":p.result==="FAILED"?"Backup failed: "+(p.error||"See Minecraft console"):p.result==="INTERRUPTED"?"Backup interrupted by plugin restart":p.result==="EXPIRED"?"Request expired":"Ready";
    if(!fresh)message+=" · Plugin heartbeat delayed; Minecraft may be offline or uploading a world ZIP";
    const last=p.result==="SUCCESS"?{ok:true,name:p.fileName||"Full backup archive",size:total,folderUrl:/^[A-Za-z0-9_-]+$/.test(p.folderId||"")?"https://drive.google.com/drive/folders/"+p.folderId:null}:null;
    return {configured:true,running:!!running,ready:fresh&&!running,status:message,progress:active?{stage:p.phase,sourceBytes:readBytes,sourceTotalBytes:rawTotal,sourceName:p.sourceName||"",sourcePercent:total?Math.min(100,100*sent/total):null,uploadedBytes:sent,uploadTotalBytes:total||null}:null,last};
  }
  async function status(){if(!cfg)return {configured:false,ready:false,running:false,status:"Not configured"};return render(await read());}
  async function start(confirmed){
    if(!cfg)return {accepted:false,message:"Full backup is not configured"};
    if(confirmed!==true)return {accepted:false,message:"Confirm that the manually created archive is complete"};
    if(submitting||now()-lastSubmit<15000&&lastSubmit>0)return {accepted:false,message:"A request is already being submitted"};
    submitting=true;
    try{
      const row=await read(true);
      if(!render(row,true).ready)return {accepted:false,message:"Plugin is not ready or a backup is already in progress"};
      const stamp=String(now())+"-"+crypto.randomBytes(8).toString("hex");
      await remote.requestFullDirect(row.id,stamp);localRequest=stamp;lastSubmit=now();cache=null;
      return {accepted:true,message:"Queued. Keep Minecraft running and do not modify or delete the archive until verified."};
    }finally{submitting=false;}
  }
  return {authorized,status,start,configured:!!cfg,configurationError};
}
const page=String.raw`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Private full server backup</title><style>
*{box-sizing:border-box}body{font:15px system-ui,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:28px 18px}main{max-width:760px;margin:auto}section{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:20px;margin:20px 0}p,small{color:#8b949e;line-height:1.6}label{display:block;margin:12px 0}input[type=password],button,a.btn{font:inherit;padding:10px 12px;border:1px solid #30363d;border-radius:8px;background:#21262d;color:#e6edf3}input[type=password]{width:100%;background:#0d1117}button{cursor:pointer;background:#1f6feb}button:disabled{opacity:.5;cursor:default}progress{width:100%;accent-color:#58a6ff}a{color:#79c0ff}#notice,#status{overflow-wrap:anywhere}#drive[hidden]{display:none}</style><main><a href="/all">← Dashboard</a><h1>Full server backup</h1><p>On demand only · Private Google Drive · Direct archive upload</p><section><label for="key">Private backup access token</label><input id="key" type="password" autocomplete="off" spellcheck="false"><p><button id="unlock">Unlock backup controls</button></p><p id="notice" role="status"></p></section><section id="controls" hidden><h2>Upload existing server archive</h2><p>Create an archive manually in the Minecraft server root using your hosting file manager. The newest regular ZIP, TAR.GZ or TGZ file is selected (or the exact filename configured in the plugin). Wait 10 seconds after compression finishes, keep Minecraft running and leave that file unchanged. No compression, SFTP or local deletion is performed by this plugin.</p><label><input type="checkbox" id="stopped"> My root archive is complete and will remain unchanged during upload.</label><button id="start" disabled>Upload Archive</button><h3 id="status" role="status">Idle</h3><p id="read"></p><progress id="meter" max="100"></progress><p id="upload"></p><p id="last"></p><a id="drive" target="_blank" rel="noopener noreferrer" hidden>Open private Drive folder</a></section></main><script>
const el=id=>document.getElementById(id);let token="",busy=false,ready=false,refreshing=false;
const fmt=n=>Number.isFinite(n)?(n/1048576).toFixed(2)+" MiB":"—";
async function api(method,body){const r=await fetch("/api/full-backup",{method,headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,cache:"no-store"});const d=await r.json();if(!r.ok)throw Error(d.message||"Request failed");return d;}
function render(d){busy=d.running;ready=d.ready;el("status").textContent=d.status;el("start").disabled=busy||!ready||!el("stopped").checked;const p=d.progress;el("meter").hidden=!p;if(p&&p.sourcePercent!==null)el("meter").value=p.sourcePercent;else el("meter").removeAttribute("value");el("read").textContent=p?"Archive: "+(p.sourceName||"Selecting...")+" · "+fmt(p.uploadTotalBytes):"";el("upload").textContent=p?"Drive acknowledged: "+fmt(p.uploadedBytes)+(p.uploadTotalBytes==null?" (checking archive)":" / "+fmt(p.uploadTotalBytes)):"";el("last").textContent=d.last?.ok?d.last.name+" · "+fmt(d.last.size)+" · checksum verified":"";el("drive").hidden=!d.last?.folderUrl;if(d.last?.folderUrl)el("drive").href=d.last.folderUrl;}
async function refresh(){if(!token||refreshing)return;refreshing=true;try{render(await api("GET"));}catch(e){el("notice").textContent=e.message;token="";el("controls").hidden=true;}finally{refreshing=false;}}
el("unlock").onclick=async()=>{token=el("key").value;el("key").value="";try{render(await api("GET"));el("controls").hidden=false;el("notice").textContent="Unlocked for this page only";}catch(e){token="";el("controls").hidden=true;el("notice").textContent=e.message;}};
el("stopped").onchange=()=>el("start").disabled=busy||!ready||!el("stopped").checked;
el("start").onclick=async()=>{if(busy||!ready||!el("stopped").checked)return;busy=true;el("start").disabled=true;try{const d=await api("POST",{stopped:true});el("notice").textContent=d.message;el("stopped").checked=false;}catch(e){el("notice").textContent=e.message;}await refresh();};
setInterval(refresh,2500);
</script></html>`;
function mountFullBackup(app,service){
  app.get("/full-backup",(req,res)=>res.set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"}).type("html").send(page));
  const gate=(req,res,next)=>{
    res.set({"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
    if(!service.configured)return res.status(503).json({message:"Private full backup is not configured. Set the deployment environment variables."});
    if(!service.authorized(req.get("Authorization")))return res.status(401).json({message:"Invalid backup access token"});
    next();
  };
  app.get("/api/full-backup",gate,async(req,res)=>{try{return res.json(await service.status());}catch(e){return res.status(503).json({message:"Private Drive status unavailable"});}});
  app.post("/api/full-backup",gate,async(req,res)=>{
    if(!req.is("application/json"))return res.status(415).json({message:"JSON required"});
    try{const result=await service.start(req.body?.stopped);return res.status(result.accepted?202:409).json(result);}catch(e){return res.status(503).json({message:"Private Drive request unavailable"});}
  });
}
module.exports={createFullBackup,mountFullBackup};
