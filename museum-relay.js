"use strict";
const {readFile}=require("node:fs/promises");
const path=require("node:path");
const {timingSafeEqual,randomUUID}=require("node:crypto");
const {URL}=require("node:url");

const MAX=12*1024*1024, MAX_INFLIGHT=32*1024*1024;
const BASE="/museum";
const API=new Set(["/api/state","/api/geometry","/api/photo","/api/upload","/api/apply"]);
const TYPES=new Set(["application/json; charset=utf-8","image/png"]);
const STATUSES=new Set([200,400,401,404,405,413,500]);
const FILES=new Map([
 ["/",["index.html","text/html; charset=utf-8"]],
 ["/index.html",["index.html","text/html; charset=utf-8"]],
 ["/studio.js",["studio.js","text/javascript; charset=utf-8"]],
 ["/studio.css",["studio.css","text/css; charset=utf-8"]]
]);
function equal(a,b){a=Buffer.from(typeof a==="string"?a:"");b=Buffer.from(b);return a.length===b.length&&timingSafeEqual(a,b)}
function headers(res){
 res.setHeader("Cache-Control","no-store");
 res.setHeader("Referrer-Policy","no-referrer");
 res.setHeader("X-Content-Type-Options","nosniff");
 res.setHeader("X-Frame-Options","DENY");
 res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
}
function send(res,status,obj){
 if(res.destroyed||res.writableEnded)return;
 res.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(obj));
}
async function read(req,max){
 const declared=Number(req.headers["content-length"]);
 if(Number.isFinite(declared)&&declared>max){req.resume();throw new Error("Too large")}
 let size=0,parts=[];for await(const chunk of req){size+=chunk.length;if(size>max)throw new Error("Too large");parts.push(chunk)}
 return Buffer.concat(parts,size);
}
function createMuseumHandler(env=process.env){
 const token=env.STUDIO_TOKEN||"",secret=env.RELAY_SECRET||"";
 const enabled=/^[a-f0-9]{64}$/i.test(token)&&secret.length>=32&&token!==secret;
 let waiting=null,lastPoll=0,inflight=0,reading=0;
 const jobs=new Map(),queue=[];
 function remove(id){const job=jobs.get(id);if(!job)return null;jobs.delete(id);inflight-=job.size;clearTimeout(job.timer);const i=queue.indexOf(id);if(i>=0)queue.splice(i,1);return job}
 function deliver(){
  if(!waiting)return;
  while(queue.length){const id=queue.shift(),job=jobs.get(id);if(!job)continue;const res=waiting;waiting=null;send(res,200,job.data);return;}
 }
 async function handle(req,res){
  headers(res);
  if(!enabled)return send(res,404,{error:"Not found"});
  const url=new URL(req.url,"http://localhost");
  if(!(url.pathname===BASE||url.pathname.startsWith(BASE+"/")))return send(res,404,{error:"Not found"});
  const route=url.pathname.slice(BASE.length)||"/",auth=req.headers.authorization;
  if(route==="/bridge/poll"&&req.method==="GET"){
   if(!equal(auth,"Bearer "+secret))return send(res,401,{error:"Unauthorized"});
   if(waiting)return send(res,409,{error:"Another poll active"});
   lastPoll=Date.now();waiting=res;
   const timer=setTimeout(()=>{if(waiting===res){waiting=null;res.writeHead(204);res.end()}},25000);
   res.on("close",()=>{clearTimeout(timer);if(waiting===res)waiting=null});deliver();return;
  }
  if(route==="/bridge/reply"&&req.method==="POST"){
   if(!equal(auth,"Bearer "+secret))return send(res,401,{error:"Unauthorized"});
   const reply=JSON.parse((await read(req,MAX*2)).toString("utf8")),job=jobs.get(reply.id);
   if(!job)return send(res,404,{error:"Expired"});
   if(!STATUSES.has(reply.status)||!TYPES.has(reply.mime)||typeof reply.body!=="string")return send(res,400,{error:"Invalid reply"});
   const bytes=Buffer.from(reply.body,"base64");remove(reply.id);
   if(!job.res.destroyed&&!job.res.writableEnded){job.res.writeHead(reply.status,{"Content-Type":reply.mime});job.res.end(bytes)}
   return send(res,200,{ok:true});
  }
  if(route.startsWith("/api/")){
   if(!equal(auth,"Bearer "+token))return send(res,401,{error:"Unauthorized"});
   if(!API.has(route)||!["GET","POST"].includes(req.method))return send(res,404,{error:"Unknown endpoint"});
   if(!waiting&&Date.now()-lastPoll>45000&&!jobs.size)return send(res,503,{error:"Museum plugin is not connected. Check your Minecraft configuration."});
   if(jobs.size+reading>=12||reading>=2||inflight+reading*MAX>=MAX_INFLIGHT){req.resume();return send(res,503,{error:"Museum Studio busy. Try again shortly."})}
   reading++;let body;try{body=await read(req,MAX)}finally{reading--}
   if(inflight+body.length>MAX_INFLIGHT)return send(res,503,{error:"Museum Studio busy. Try again shortly."});
   const id=randomUUID(),size=body.length;inflight+=size;
   const timer=setTimeout(()=>{remove(id);send(res,504,{error:"Museum plugin timed out. Refresh before retrying."})},180000);
   jobs.set(id,{res,timer,size,data:{id,method:req.method,path:route,query:url.search.slice(1),body:body.toString("base64")}});
   res.on("close",()=>remove(id));queue.push(id);deliver();return;
  }
  if(req.method!=="GET")return send(res,405,{error:"Method not allowed"});
  const file=FILES.get(route);if(!file)return send(res,404,{error:"Not found"});
  const data=await readFile(path.join(__dirname,"museum-studio",file[0]));res.writeHead(200,{"Content-Type":file[1]});res.end(data);
 }
 return {enabled,handle:(req,res)=>handle(req,res).catch(()=>send(res,400,{error:"Invalid request"}))};
}
function mountMuseumStudio(app,env=process.env){
 const museum=createMuseumHandler(env);
 // Run before express.json() so the raw authenticated upload and relay envelopes
 // are never consumed by the dashboard's default JSON body parser.
 app.use((req,res,next)=>{
  const pathname=req.url.split("?")[0];
  if(pathname!==BASE&&!pathname.startsWith(BASE+"/"))return next();
  return museum.handle(req,res);
 });
 return museum.enabled;
}
module.exports={createMuseumHandler,mountMuseumStudio};
