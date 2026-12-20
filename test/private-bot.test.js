"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {getPrivateBotConfig,getServerConfigs}=require("../server-config");
const {privateGate,mountPrivatePanel}=require("../private-panel");
const settings=require("../settings.json");
const token="T3sT!9";
const host="owner-only.example.invalid";
const env={PRIVATE_BOT_HOST:host,PRIVATE_BOT_TOKEN:token};
test("private configuration is opt-in, fails closed, and cannot alter public settings",()=>{
  const previous=JSON.stringify(settings);
  assert.equal(getPrivateBotConfig(settings,{}),null);
  assert.throws(()=>getPrivateBotConfig(settings,{PRIVATE_BOT_HOST:host}),/TOKEN/);
  assert.throws(()=>getPrivateBotConfig(settings,{...env,PRIVATE_BOT_TOKEN:"12345"}),/TOKEN/);
  const p=getPrivateBotConfig(settings,env);
  assert.equal(p.config.server.ip,host);
  assert.equal(p.config["bot-account"].username,"unnamed");
  assert.equal(p.config.utils["auto-auth"].enabled,false);
  assert.equal(p.config.discord.enabled,false);
  assert.equal(p.config.server.version,"1.21.11");
  assert.equal(getPrivateBotConfig(settings,{...env,PRIVATE_BOT_VERSION:""}).config.server.version,"");
  assert.equal(getServerConfigs(settings,env).length,settings.servers.filter(s=>s.enabled!==false).length);
  assert.ok(!JSON.stringify(getServerConfigs(settings,env)).includes(host));
  assert.equal(JSON.stringify(settings),previous);
});
function gate(auth, tokenOverride=token, method="GET", headers={}, middleware=privateGate(tokenOverride)) {
  let next=false; const out={headers:{},statusCode:200,body:""};
  const req={method,get(name){return ({authorization:auth,host:"panel.example",...headers})[name.toLowerCase()];}};
  const res={set(k,v){out.headers[k]=v;return this;},status(n){out.statusCode=n;return this;},type(){return this;},send(v){out.body=v;return this;},sendStatus(n){out.statusCode=n;return this;}};
  middleware(req,res,()=>next=true);
  return {...out,next};
}
const valid="Basic "+Buffer.from("admin:"+token).toString("base64");
test("owner authentication is mandatory and responses cannot be cached",()=>{
  assert.equal(gate().statusCode,401);
  assert.equal(gate("Basic "+Buffer.from("admin:wrong").toString("base64")).statusCode,401);
  assert.equal(gate(valid,"").statusCode,401);
  assert.equal(gate(valid).next,true);
  assert.equal(gate(valid).headers["Cache-Control"],"private, no-store");
  assert.equal(gate(valid,token,"POST",{"sec-fetch-site":"cross-site"}).statusCode,403);
  assert.equal(gate(valid,token,"POST",{origin:"https://another.example"}).statusCode,403);
  assert.equal(gate(valid,token,"POST",{origin:"https://panel.example","sec-fetch-site":"same-origin"}).next,true);
});
test("private route is gated before session router",()=>{
  const app={use(...args){this.args=args;}};
  const session={router:()=>{}};
  mountPrivatePanel(app,session,token);
  assert.equal(app.args[0],"/admin/bot");
  assert.equal(app.args[2],session.router);
  assert.equal(typeof app.args[1],"function");
});

test("AI sees only public sessions and redacts private host even from pasted questions",async()=>{
  const {createAI}=require("../ai");
  let payload;
  const service=createAI({
    sessions:getServerConfigs(settings,env).map(({id,config})=>({status:()=>({id,name:config.name,host:config.server.ip}),getLogs:()=>[]})),
    backup:{status:()=>({})},
    env:{...env,AI_ENABLED:"true",AI_ACCESS_TOKEN:"b".repeat(32),GROQ_API_KEY:"test-key"},
    fetcher:async(_,options)=>{payload=JSON.parse(options.body);return {ok:true,json:async()=>({choices:[{message:{content:host.toUpperCase()}}]})};}
  });
  assert.equal(service.status().servers.length,settings.servers.filter(s=>s.enabled!==false).length);
  const result=await service.ask({question:"check "+host.toUpperCase()+" "+token});
  assert.equal(result.status,200);
  assert.ok(!JSON.stringify(payload).toLowerCase().includes(host));
  assert.ok(!JSON.stringify(payload).includes(token));
  assert.equal(result.answer,"[REDACTED]");
});

test("five incorrect attempts trigger a shared temporary lockout",()=>{
  let now=1000;
  const middleware=privateGate(token,()=>now);
  for(let i=0;i<10;i++) assert.equal(gate(undefined,token,"GET",{},middleware).statusCode,401);
  const wrong="Basic "+Buffer.from("admin:wrong").toString("base64");
  for(let i=0;i<5;i++) assert.equal(gate(wrong,token,"GET",{},middleware).statusCode,401);
  assert.equal(gate(wrong,token,"GET",{},middleware).statusCode,429);
  assert.equal(gate(valid,token,"GET",{},middleware).statusCode,429);
  now+=300001;
  assert.equal(gate(valid,token,"GET",{},middleware).next,true);
});

test("Shadow Peaks is public, offline account and no AuthMe",()=>{
  const entry=getServerConfigs(settings,env).find(s=>s.id==="server5");
  assert.equal(entry.config.server.ip,"shadowpeaks338.mcsh.gg");
  assert.equal(entry.config.server.port,25565);
  assert.equal(entry.config.server.version,"1.21.11");
  assert.equal(entry.config["bot-account"].username,"unnamed");
  assert.equal(entry.config.utils["auto-auth"].enabled,false);
  assert.equal(entry.config["bot-account"].type,"offline");
  assert.equal(getPrivateBotConfig(settings,env).config.server.ip,host);
});
