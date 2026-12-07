"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { installMovementCompatibility } = require("../movement-compat");
function fake(protocol) {
  const packets = [], warnings = [];
  const bot = { registry:{version:{version:protocol}}, _client:{ state:"play", write(name,packet){ packets.push([name,packet]); }} };
  installMovementCompatibility(bot, msg=>warnings.push(msg));
  return {bot, packets, warnings};
}
test("modern movement writes tick_end", () => {
  const {bot,packets} = fake(768);
  bot._client.write("position", {x:1,y:2,z:3});
  assert.deepEqual(packets.map(p=>p[0]),["position","tick_end"]);
});
test("legacy movement does not write tick_end", () => {
  const {bot,packets} = fake(767);
  bot._client.write("position", {x:1,y:2,z:3});
  assert.deepEqual(packets.map(p=>p[0]),["position"]);
});
test("invalid coordinates and rotation are not transmitted", () => {
  const {bot,packets,warnings}=fake(774);
  bot._client.write("position",{x:NaN,y:2,z:3});
  bot._client.write("look",{yaw:0,pitch:Infinity});
  assert.equal(packets.length,0);
  assert.equal(warnings.length,1);
});
test("non-movement packets pass through without tick_end", () => {
  const {bot,packets}=fake(774);
  bot._client.write("teleport_confirm",{teleportId:1});
  assert.deepEqual(packets.map(p=>p[0]),["teleport_confirm"]);
});
