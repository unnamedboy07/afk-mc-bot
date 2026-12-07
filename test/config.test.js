"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { getServerConfigs } = require("../server-config");
const { createLogger } = require("../logger");
const defaults = { name:"Bot", server:{ip:"localhost",port:25565,version:""}, "bot-account":{username:"SameBot",type:"offline"}, utils:{"auto-auth":{enabled:false}} };
test("legacy single-server configuration", () => {
  assert.equal(getServerConfigs(defaults)[0].config.server.port, 25565);
});
test("two independent configurations inherit the same bot name and override addresses", () => {
  const configs = getServerConfigs({...defaults,servers:[{id:"one",server:{ip:"one.example.com"}},{id:"two",server:{ip:"two.example.com",port:25566}}]});
  assert.equal(configs.length,2);
  assert.equal(configs[0].config["bot-account"].username,configs[1].config["bot-account"].username);
  assert.equal(configs[1].config.server.port,25566);
  assert.equal(configs[0].config.server.ip,"one.example.com");
  assert.equal(defaults.server.ip,"localhost");
});
test("reject duplicate ids and duplicate connections", () => {
  assert.throws(()=>getServerConfigs({...defaults,servers:[{id:"one"},{id:"one",server:{port:25566}}]}),/duplicate/);
  assert.throws(()=>getServerConfigs({...defaults,servers:[{id:"one"},{id:"two"}]}),/Duplicate server/);
});
test("disabled server and account override", () => {
  const configs=getServerConfigs({...defaults,servers:[{id:"off",enabled:false},{id:"on","bot-account":{username:"OtherBot"}}]});
  assert.equal(configs.length,1);
  assert.equal(configs[0].config["bot-account"].username,"OtherBot");
  assert.equal(configs[0].config["bot-account"].type,"offline");
});
test("log buffers are independent",()=>{
  const a=createLogger("one"),b=createLogger("two");
  a.addLog("a"); b.addLog("b");
  assert.match(a.getLogs()[0],/\[one\] a/);
  assert.match(b.getLogs()[0],/\[two\] b/);
  assert.equal(a.getLogs().length,1);
});
