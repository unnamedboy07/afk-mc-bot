"use strict";
const crypto=require("node:crypto");
const {drive}=require("./backup");
const CHUNK=4*1024*1024, MAX=5*1024**4;
function createManualWorldUpload(env=process.env,deps={}){
  const token=env.FULL_BACKUP_TOKEN||"";
  const job="manual-"+(env.BACKUP_JOB_ID||"konoha-world");
  const configured=token.length>=32&&/^[\w-]{1,50}$/.test(job)&&["GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET","GOOGLE_REFRESH_TOKEN"].every(k=>env[k]);
  const remote=configured?(deps.drive||drive)({job,privateFull:true,manualWorld:true,clientId:env.GOOGLE_CLIENT_ID,clientSecret:env.GOOGLE_CLIENT_SECRET,refreshToken:env.GOOGLE_REFRESH_TOKEN}):null;
  let active=null;
  const publish=env.MANUAL_WORLD_PUBLIC!=="false";
  async function publishExisting(){if(remote&&publish)await remote.publishManualWorldFiles();}
  const hash=v=>crypto.createHash("sha256").update(v).digest();
  const authorized=v=>configured&&typeof v==="string"&&v.startsWith("Bearer ")&&crypto.timingSafeEqual(hash(v.slice(7)),hash(token));
  const status=()=>({configured:!!configured,chunkSize:CHUNK,upload:active?{id:active.id,name:active.name,size:active.size,received:active.received,uploaded:active.uploaded,state:active.state,stage:active.stage,ready:active.state==="running"&&!active.queue&&active.received<active.size&&!active.parsing,folderUrl:active.folderUrl||null}:null});
  function wake(s){if(s.wake){const w=s.wake;s.wake=null;w();}}
  async function* stream(s){
    let tail=Buffer.alloc(0);
    try{
      while(true){
        if(s.cancelled)throw Error("Cancelled");
        if(s.queue){
          const data=s.queue;s.queue=null;
          if(s.consumed===0&&data.readUInt32LE(0)!==0x04034b50)throw Error("Not a nonempty ZIP archive");
          s.consumed+=data.length;
          tail=Buffer.concat([tail,data.subarray(Math.max(0,data.length-65557))]).subarray(-65557);
          if(s.consumed===s.size){
            let found=false;
            for(let i=tail.length-22;i>=0;i--){if(tail.readUInt32LE(i)===0x06054b50&&i+22+tail.readUInt16LE(i+20)===tail.length&&tail.readUInt16LE(i+4)===0&&tail.readUInt16LE(i+6)===0){found=true;break;}}
            if(!found)throw Error("ZIP end record missing or split archive");
            yield data;return;
          }
          yield data;
        }else{
          await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>{s.wake=null;reject(Error("Upload idle timeout"));},180000);
            timer.unref?.();
            s.wake=()=>{clearTimeout(timer);resolve();};
          });
        }
      }
    }finally{s.queue=null;}
  }
  function start(name,size){
    if(!configured)throw Error("Not configured");
    if(active?.state==="running")throw Error("Another upload is running");
    if(typeof name!=="string"||!name.toLowerCase().endsWith(".zip")||!Number.isSafeInteger(size)||size<22||size>MAX)throw Error("Select a valid ZIP file (up to 5 TiB)");
    name=name.split(/[\\/]/).pop().replace(/[^a-zA-Z0-9_.-]/g,"_").slice(-80);
    const s=active={id:crypto.randomUUID(),name,size,received:0,consumed:0,uploaded:0,state:"running",stage:"Preparing private Google Drive folder",queue:null,parsing:false,cancelled:false};
    (async()=>{
      try{
        const folder=await remote.privateFolder();
        s.stage="Receiving ZIP and uploading to Drive";
        const result=await remote.upload(stream(s),folder,{update(p){if(p.uploadedBytes!==undefined)s.uploaded=p.uploadedBytes;if(p.stage)s.stage=p.stage;}},new Date().toISOString(),{name,size,key:s.id,modifiedAt:new Date().toISOString()});
        if(!result?.id||Number(result.size)!==size)throw Error("Missing verified upload metadata");
        s.stage="Google Drive checksum verified";
        if(publish){try{s.stage="Publishing verified PC ZIP";await remote.publishManualWorldFiles(result.id);s.stage="Google Drive checksum verified; public download available";}catch(e){s.stage="Backup verified; public sharing failed. Check Drive permissions.";console.warn("[ManualWorldUpload] Public sharing failed:",e.message);}}
        s.state="complete";s.folderUrl="https://drive.google.com/drive/folders/"+folder;
      }catch(e){s.state="failed";s.stage=s.cancelled?"Upload cancelled":"Upload failed; check ZIP and Drive configuration. See bot logs.";console.warn("[ManualWorldUpload]",e.message);}
      finally{s.queue=null;wake(s);}
    })();
    return status();
  }
  function reserve(id,offset,length){
    const s=active;
    if(!s||id!==s.id||s.state!=="running"||s.cancelled||s.queue||s.parsing||offset!==s.received)return null;
    if(!Number.isSafeInteger(length)||length!==Math.min(CHUNK,s.size-offset)||length<=0)return null;
    s.parsing=true;return s;
  }
  function accept(s,data){
    if(s!==active||s.state!=="running"||s.cancelled||!Buffer.isBuffer(data)||data.length!==Math.min(CHUNK,s.size-s.received))throw Error("Invalid upload chunk");
    s.queue=data;s.received+=data.length;wake(s);return status();
  }
  function cancel(id){const s=active;if(s?.id===id&&s.state==="running"&&s.received<s.size){s.cancelled=true;wake(s);}return status();}
  return {configured,authorized,status,start,reserve,accept,cancel,publishExisting};
}
const page=String.raw`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Manual world backup</title><style>
*{box-sizing:border-box}body{background:#0d1117;color:#e6edf3;font:15px system-ui;margin:0;padding:28px 18px}main{max-width:760px;margin:auto}section{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:20px;margin:20px 0}p,label{color:#8b949e;line-height:1.6}a{color:#79c0ff}input,button{font:inherit;padding:10px;border:1px solid #30363d;border-radius:8px;background:#21262d;color:#e6edf3}input{width:100%;margin:8px 0}button{cursor:pointer;background:#1f6feb}button:disabled{opacity:.45}progress{width:100%;accent-color:#58a6ff}#notice{overflow-wrap:anywhere}</style><main><a href="/all">← Dashboard</a><h1>Upload world backup from PC</h1><p>Upload an existing world ZIP to Google Drive. Verified PC ZIPs are shared with anyone with the link unless public sharing is disabled by the operator. Do not upload private data or full server archives. Manual uploads are not automatically deleted.</p><section><label for="token">Private backup access token</label><input type="password" id="token" autocomplete="off"><button id="unlock">Unlock</button></section><section id="panel" hidden><label for="file">Minecraft world ZIP</label><input type="file" id="file" accept=".zip,application/zip"><button id="upload">Upload ZIP from PC</button> <button id="cancel" disabled>Cancel</button><p id="stage"></p><label>Received from PC</label><progress id="received" max="100" value="0"></progress><label>Uploaded to Google Drive</label><progress id="sent" max="100" value="0"></progress><p id="counts"></p><a id="folder" target="_blank" rel="noopener noreferrer" hidden>Open private Drive folder</a></section><p id="notice" role="status"></p></main><script>
const el=id=>document.getElementById(id),base="/api/manual-world-upload";let token="",id=null,busy=false,stop=false;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path="",method="GET",body,headers={}){
  const r=await fetch(base+path,{method,headers:{Authorization:"Bearer "+token,...headers},body,cache:"no-store"});const d=await r.json();if(!r.ok){const e=Error(d.message||"Request failed");e.status=r.status;throw e;}return d;
}
function display(s){const u=s.upload;if(!u)return;el("received").value=100*u.received/u.size;el("sent").value=100*u.uploaded/u.size;el("stage").textContent=u.stage;const fmt=n=>(n/1048576).toFixed(1)+" MiB";el("counts").textContent=fmt(u.uploaded)+" / "+fmt(u.size)+" acknowledged by Drive";el("folder").hidden=!u.folderUrl;if(u.folderUrl)el("folder").href=u.folderUrl;}
el("unlock").onclick=async()=>{if(busy)return;token=el("token").value;el("token").value="";try{const s=await api();display(s);el("panel").hidden=false;el("notice").textContent="Unlocked";}catch(e){el("panel").hidden=true;el("notice").textContent=e.message;}};
el("cancel").onclick=async()=>{stop=true;el("cancel").disabled=true;try{await api("/cancel","POST",JSON.stringify({id}),{"Content-Type":"application/json"});}catch(e){el("notice").textContent=e.message;}};
el("upload").onclick=async()=>{
  const f=el("file").files[0];if(!f||!f.name.toLowerCase().endsWith(".zip")){el("notice").textContent="Select a ZIP file first.";return;}if(busy)return;busy=true;stop=false;el("upload").disabled=true;el("file").disabled=true;el("folder").hidden=true;
  try{
    let s=await api("/start","POST",JSON.stringify({name:f.name,size:f.size}),{"Content-Type":"application/json"});id=s.upload.id;el("cancel").disabled=false;el("notice").textContent="Keep this tab open during upload.";
    while(true){
      const u=s.upload;if(!u||u.id!==id)throw Error("Upload session lost");display(s);
      if(u.state==="complete"){el("notice").textContent=u.stage;break;}
      if(u.state==="failed")throw Error(u.stage);
      if(stop)throw Error("Upload cancelled or cancellation requested.");
      if(u.ready){
        const offset=u.received;
        try{s=await api("/chunk","POST",f.slice(offset,offset+s.chunkSize),{"Content-Type":"application/octet-stream","X-Upload-Id":id,"X-Upload-Offset":String(offset)});continue;}
        catch(e){if(e.status&&e.status!==409)throw e;}
      }
      if(u.received===u.size)el("cancel").disabled=true;
      await sleep(800);s=await api();
    }
  }catch(e){el("notice").textContent=e.message;}finally{busy=false;el("upload").disabled=false;el("file").disabled=false;el("cancel").disabled=true;}
};
window.addEventListener("beforeunload",e=>{if(busy){e.preventDefault();e.returnValue="";}});
</script></html>`;
function mountManualWorldUpload(app,service){
  const express=require("express"),base="/api/manual-world-upload";
  app.get("/manual-world-upload",(req,res)=>res.set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"}).type("html").send(page));
  const gate=(req,res,next)=>{res.set({"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});if(!service.configured)return res.status(503).json({message:"Set FULL_BACKUP_TOKEN and Google Drive OAuth environment variables."});if(!service.authorized(req.get("Authorization")))return res.status(401).json({message:"Invalid backup access token"});next();};
  app.get(base,gate,(req,res)=>res.json(service.status()));
  app.post(base+"/start",gate,(req,res)=>{try{res.json(service.start(req.body?.name,req.body?.size));}catch(e){res.status(409).json({message:e.message});}});
  app.post(base+"/cancel",gate,(req,res)=>res.json(service.cancel(req.body?.id)));
  const raw=express.raw({type:"application/octet-stream",limit:CHUNK,inflate:false});
  app.post(base+"/chunk",gate,(req,res)=>{
    if(!req.is("application/octet-stream"))return res.status(415).json({message:"Binary chunk required"});
    const s=service.reserve(req.get("X-Upload-Id"),Number(req.get("X-Upload-Offset")),Number(req.get("Content-Length")));
    if(!s)return res.status(409).json({message:"Chunk not ready; refresh upload status"});
    const release=()=>{s.parsing=false;};res.once("close",release);
    raw(req,res,err=>{release();if(err)return res.status(400).json({message:"Invalid chunk"});try{res.json(service.accept(s,req.body));}catch(e){res.status(409).json({message:e.message});}});
  });
}
module.exports={createManualWorldUpload,mountManualWorldUpload,CHUNK};
