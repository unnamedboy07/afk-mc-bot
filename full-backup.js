"use strict";
const crypto=require("node:crypto");
const {getConfig,drive,streamWorld,createProgress,progressSnapshot}=require("./backup");

function createFullBackup(env=process.env,deps={}) {
  const token=env.FULL_BACKUP_TOKEN||"";
  let cfg=null, configurationError="";
  if(env.FULL_BACKUP_ENABLED==="true") {
    try {
      if(token.length<32)throw Error("Set FULL_BACKUP_TOKEN to a random secret of at least 32 characters");
      if(env.BACKUP_ENABLED==="true")throw Error("Full backup requires the automatic SFTP uploader to be disabled; direct plugin mode is supported");
      const originalJob=env.BACKUP_JOB_ID||"konoha-world";
      const job="full-"+originalJob;
      cfg=getConfig({...env,BACKUP_ENABLED:"true",BACKUP_SOURCE_MODE:"world",BACKUP_WORLD_PATHS:"/server",BACKUP_JOB_ID:job});
      cfg={...cfg,roots:["/"],privateFull:true};
    }catch(err){configurationError=err.message;}
  }
  const state={running:false,status:"Idle",progress:null,last:null};
  const progress=createProgress(state,()=>{});
  const makeDrive=deps.drive||drive,stream=deps.streamWorld||streamWorld;
  function authorized(value) {
    if(!cfg||typeof value!=="string"||!value.startsWith("Bearer "))return false;
    const hash=v=>crypto.createHash("sha256").update(v).digest();
    return crypto.timingSafeEqual(hash(value.slice(7)),hash(token));
  }
  function status(){
    return {configured:!!cfg,running:state.running,status:state.status,progress:progressSnapshot(state.progress),last:state.last};
  }
  function start(stopped) {
    if(!cfg)return {accepted:false,message:"Full backup is not configured"};
    if(stopped!==true)return {accepted:false,message:"Stop Minecraft and confirm before starting"};
    if(state.running)return {accepted:false,message:"A full backup is already running"};
    state.running=true;state.last=null;
    const startedAt=new Date().toISOString();
    progress.begin("Checking private Google Drive destination");
    (async()=>{
      try{
        const remote=makeDrive(cfg),folder=await remote.privateFolder();
        const result=await stream(cfg,progress,input=>remote.upload(input,folder,progress,startedAt));
        state.last={ok:true,name:result.name,size:Number(result.size),completedAt:new Date().toISOString(),folderUrl:"https://drive.google.com/drive/folders/"+encodeURIComponent(folder)};
        state.status="Verified full server backup complete";
        console.log("[FullBackup] Verified private full-server archive");
      }catch(err){
        state.last={ok:false,completedAt:new Date().toISOString()};
        state.status="Backup failed; server files may have changed, SFTP/Drive access may have failed, or destination may not be private. Check configuration and retry with the server stopped.";
        console.warn("[FullBackup] Full backup failed ("+(err?.name||"Error")+")");
      }finally{state.running=false;progress.clear();}
    })();
    return {accepted:true,message:"Full server backup started. Keep Minecraft stopped until verification finishes."};
  }
  return {authorized,status,start,configured:!!cfg,configurationError};
}

const page=String.raw`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Private full server backup</title><style>
*{box-sizing:border-box}body{font:15px system-ui,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:28px 18px}main{max-width:760px;margin:auto}section{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:20px;margin:20px 0}p,small{color:#8b949e;line-height:1.6}label{display:block;margin:12px 0}input[type=password],button,a.btn{font:inherit;padding:10px 12px;border:1px solid #30363d;border-radius:8px;background:#21262d;color:#e6edf3}input[type=password]{width:100%;background:#0d1117}button{cursor:pointer;background:#1f6feb}button:disabled{opacity:.5;cursor:default}progress{width:100%;accent-color:#58a6ff}a{color:#79c0ff}#notice,#status{overflow-wrap:anywhere}#drive[hidden]{display:none}</style><main><a href="/all">← Dashboard</a><h1>Full server backup</h1><p>On demand only · Private Google Drive · TAR.GZ</p><section><label for="key">Private backup access token</label><input id="key" type="password" autocomplete="off" spellcheck="false"><p><button id="unlock">Unlock backup controls</button></p><p id="notice" role="status"></p></section><section id="controls" hidden><h2>Offline server snapshot</h2><p>Stop the SMP bot, save and stop Minecraft in your hosting panel. Leave the server stopped until verification completes. All readable regular files and directories in the SFTP root are included except the backups folder and session.lock files. Symbolic links and special files cause a safe failure.</p><label><input type="checkbox" id="stopped"> I have stopped Minecraft and will leave it stopped.</label><button id="start" disabled>Create Full Backup</button><h3 id="status" role="status">Idle</h3><p id="read"></p><progress id="meter" max="100"></progress><p id="upload"></p><p id="last"></p><a id="drive" target="_blank" rel="noopener noreferrer" hidden>Open private Drive folder</a></section></main><script>
const el=id=>document.getElementById(id);let token="",busy=false,refreshing=false;
const fmt=n=>Number.isFinite(n)?(n/1048576).toFixed(2)+" MiB":"—";
async function api(method,body){const r=await fetch("/api/full-backup",{method,headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,cache:"no-store"});const d=await r.json();if(!r.ok)throw Error(d.message||"Request failed");return d;}
function render(d){busy=d.running;el("status").textContent=d.status;el("start").disabled=busy||!el("stopped").checked;const p=d.progress;el("meter").hidden=!p;if(p&&p.sourcePercent!==null)el("meter").value=p.sourcePercent;else el("meter").removeAttribute("value");el("read").textContent=p?"Source: "+fmt(p.sourceBytes)+" / "+fmt(p.sourceTotalBytes)+" · "+p.filesDone+" files read"+(p.filesTotal==null?"":" / "+p.filesTotal):"";el("upload").textContent=p?"Drive acknowledged: "+fmt(p.uploadedBytes)+(p.uploadTotalBytes==null?" (compressed total known at end)":" / "+fmt(p.uploadTotalBytes))+" · "+fmt(p.uploadSpeedBytesPerSecond)+"/s":"";el("last").textContent=d.last?.ok?d.last.name+" · "+fmt(d.last.size)+" · checksum verified":"";el("drive").hidden=!d.last?.ok;if(d.last?.ok)el("drive").href=d.last.folderUrl;}
async function refresh(){if(!token||refreshing)return;refreshing=true;try{render(await api("GET"));}catch(e){el("notice").textContent=e.message;token="";el("controls").hidden=true;}finally{refreshing=false;}}
el("unlock").onclick=async()=>{token=el("key").value;el("key").value="";try{render(await api("GET"));el("controls").hidden=false;el("notice").textContent="Unlocked for this page only";}catch(e){token="";el("controls").hidden=true;el("notice").textContent=e.message;}};
el("stopped").onchange=()=>el("start").disabled=busy||!el("stopped").checked;
el("start").onclick=async()=>{if(busy||!el("stopped").checked)return;busy=true;el("start").disabled=true;try{const d=await api("POST",{stopped:true});el("notice").textContent=d.message;el("stopped").checked=false;}catch(e){el("notice").textContent=e.message;}await refresh();};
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
  app.get("/api/full-backup",gate,(req,res)=>res.json(service.status()));
  app.post("/api/full-backup",gate,(req,res)=>{
    if(!req.is("application/json"))return res.status(415).json({message:"JSON required"});
    const result=service.start(req.body?.stopped);
    return res.status(result.accepted?202:409).json(result);
  });
}
module.exports={createFullBackup,mountFullBackup};
