"use strict";
const { randomBytes }=require("node:crypto");
const { drive,progressSnapshot }=require("./backup");

function createDirectMonitor(env=process.env,makeDrive=drive,now=Date.now){
  const job=env.BACKUP_JOB_ID||"konoha-world";
  const ready=/^[A-Za-z0-9_-]{1,50}$/.test(job)&&Boolean(env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET&&env.GOOGLE_REFRESH_TOKEN);
  const remote=ready?makeDrive({job,clientId:env.GOOGLE_CLIENT_ID,clientSecret:env.GOOGLE_CLIENT_SECRET,refreshToken:env.GOOGLE_REFRESH_TOKEN}):null;
  let timer,stopped=false,inflight=null,record=null,unavailable=false,requesting=false,lastForcedAt=null,pendingRequest=null;
  const num=(v,fallback=0)=>{if(v==null||v==="")return fallback;const n=Number(v);return Number.isSafeInteger(n)&&n>=0?n:fallback;};
  const iso=v=>{const n=Date.parse(v);return Number.isFinite(n)?new Date(n).toISOString():null;};
  const isoMs=n=>n>0&&n<=8640000000000000?new Date(n).toISOString():null;
  const phases={WAITING:"Waiting for completed DriveBackupV2 ZIP",UPLOADING:"Uploading directly from MCServerHost to Google Drive",VERIFYING:"Verifying Google Drive backup and retention",RETRY:"Failed; retry in 15 minutes"};
  const manualLabels={CHECKING:"Checking for a completed ZIP",NO_NEW:"No new eligible completed ZIP found.",SUCCESS:"Upload verified successfully.",FAILED:"Upload check failed. See MCServerHost logs."};
  function status(){
    const p=record?.appProperties||{};
    const updated=num(p.updatedAt),start=num(p.startedAt),sent=num(p.sent),total=num(p.total);
    const connected=ready&&!unavailable&&updated>0&&now()-updated<180000&&updated-now()<60000;
    const active=connected&&["UPLOADING","VERIFYING"].includes(p.phase);
    const requested=pendingRequest||p.manualRequest;
    const pending=connected&&Boolean(requested&&requested!==p.manualSeen);
    const manualAt=Number(String(requested||p.manualSeen||"").split("-")[0]);
    const lastManualCheck=Number.isSafeInteger(manualAt)&&manualAt>0?{at:isoMs(manualAt),status:pending?"Upload check requested; awaiting plugin.":manualLabels[p.manualResult]||"Request received."}:null;
    const progress=active&&total>0&&sent<=total&&start>0?progressSnapshot({stage:phases[p.phase],sourceKind:"direct",startedAt:start,transferStartedAt:start,updatedAt:updated,sourceBytes:sent,sourceTotalBytes:total,uploadedBytes:sent,uploadTotalBytes:total,filesDone:sent===total?1:0,filesScanned:1,filesTotal:1},Math.max(start,updated)):null;
    return {enabled:ready,sourceMode:"direct",directConnected:connected,running:active||pending||requesting,
      status:!ready?"Configuration required: Google OAuth settings":unavailable?"Direct status unavailable; check Google Drive access":!connected?"Waiting for direct backup plugin (no recent heartbeat)":phases[p.phase]||"Waiting for direct backup plugin",
      lastSuccess:iso(p.lastSuccess),lastBytes:num(p.lastBytes,null),retained:num(p.retained,null),keep:num(p.keep,6),nextBackup:connected&&p.phase==="RETRY"?isoMs(num(p.retryAt)):null,progress,lastManualCheck};
  }
  async function poll(){
    if(stopped||!remote)return;
    if(inflight)return inflight;
    inflight=(async()=>{
      try{
        record=await remote.directStatus();unavailable=false;
        const p=record?.appProperties||{};
        if(pendingRequest&&(p.manualRequest===pendingRequest||p.manualSeen===pendingRequest))pendingRequest=null;
      }catch(e){if(!unavailable)console.warn("[Direct backup] Status unavailable: "+e.message);unavailable=true;}
    })();
    try{await inflight;}finally{inflight=null;}
  }
  async function forceUpload(){
    if(stopped||!remote)return {accepted:false,code:"disabled",message:"Direct backup monitor is not configured."};
    if(requesting||status().running)return {accepted:false,code:"busy",message:"An upload or check is already running."};
    if(lastForcedAt!==null&&now()-lastForcedAt<15000)return {accepted:false,code:"cooldown",message:"Please allow 15 seconds between manual checks."};
    requesting=true;lastForcedAt=now();
    try{
      await poll();
      const s=status(),p=record?.appProperties||{};
      if(!s.directConnected||!record?.id)return {accepted:false,code:"disabled",message:"The direct uploader is not reporting; check the Minecraft plugin."};
      if(["UPLOADING","VERIFYING"].includes(p.phase)||(p.manualRequest&&p.manualRequest!==p.manualSeen))return {accepted:false,code:"busy",message:"An upload or check is already running."};
      const stamp=String(now())+"-"+randomBytes(8).toString("hex");
      const result=await remote.requestDirectUpload(record.id,stamp);
      if(result?.appProperties)record=result;
      pendingRequest=stamp;
      return {accepted:true,code:"accepted",message:"Requested a direct upload check. The Minecraft plugin will pick it up."};
    }catch(e){return {accepted:false,code:"unavailable",message:"Could not send the request to Google Drive."};}
    finally{requesting=false;}
  }
  return {start(){if(stopped||timer||!remote)return;console.log("[Direct backup] Monitoring Minecraft plugin; Altare will not transfer world data.");void poll();timer=setInterval(()=>void poll(),5000);},stop(){stopped=true;clearInterval(timer);},status,forceUpload};
}
module.exports={createDirectMonitor};
