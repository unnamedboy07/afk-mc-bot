"use strict";

const movementPackets = new Set(["position", "position_look", "look", "flying"]);
const requiredFields = {
  position: ["x", "y", "z"],
  position_look: ["x", "y", "z", "yaw", "pitch"],
  look: ["yaw", "pitch"],
  flying: []
};

// Compatibility shim for the locked Mineflayer 4.35.0 release,
// which does not send the modern client tick-end packet.
function installMovementCompatibility(bot, log) {
  const client = bot._client;
  const write = client.write.bind(client);
  let warned = false;
  client.write = function(name, packet) {
    if (!movementPackets.has(name)) return write(name, packet);
    if (!requiredFields[name].every(key => Number.isFinite(packet?.[key]))) {
      if (!warned) {
        warned = true;
        log("[Physics] Refused non-finite movement packet; check server version and physics configuration");
      }
      return;
    }
    const result = write(name, packet);
    // Protocol 768 (Java 1.21.2) introduced tick_end.
    // Resolve at send time, after automatic protocol negotiation.
    const protocol = bot.registry?.version?.version ?? client.protocolVersion;
    if (Number.isInteger(protocol) && protocol >= 768 && client.state === "play") {
      write("tick_end", {});
    }
    return result;
  };
}
module.exports = { installMovementCompatibility };
