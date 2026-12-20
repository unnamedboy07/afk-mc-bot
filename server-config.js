"use strict";

function merge(base, patch) {
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Invalid configuration key");
    result[key] = value && typeof value === "object" && !Array.isArray(value) &&
      result[key] && typeof result[key] === "object" && !Array.isArray(result[key])
      ? merge(result[key], value) : value;
  }
  return result;
}

function getServerConfigs(settings, env = process.env) {
  const { servers, ...defaults } = settings;
  if (servers !== undefined && !Array.isArray(servers)) throw new Error("servers must be an array");
  const entries = servers === undefined ? [{ id: "default" }] : servers;
  const ids = new Set();
  const targets = new Set();
  const result = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Invalid server entry");
    const { id, enabled, ...overrides } = entry;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,48}$/.test(id) || ids.has(id)) throw new Error("Invalid or duplicate server id: " + id);
    ids.add(id);
    if (enabled === false) continue;
    const config = merge(defaults, overrides);
    config.name = overrides.name || (servers ? id : defaults.name) || "UNNAMED AFK MC Bot";
    if (typeof config.server?.ip !== "string" || !config.server.ip.trim()) throw new Error("Missing server IP: " + id);
    config.server = { ...config.server, ip: config.server.ip.trim(), port: Number(config.server.port ?? 25565) };
    if (!Number.isInteger(config.server.port) || config.server.port < 1 || config.server.port > 65535) throw new Error("Invalid port: " + id);
    if (typeof config["bot-account"]?.username !== "string" || !config["bot-account"].username.trim()) throw new Error("Missing username: " + id);
    // AstraLogin credentials belong in private deployment variables, not settings.json.
    // Only the SMP session uses this variable; the other server stays unchanged.
    if (id === "server1" && config.server.ip.toLowerCase() === "smp.konohasmp.qd.je" && env.SMP_BOT_PASSWORD) {
      const password = env.SMP_BOT_PASSWORD;
      if (typeof password !== "string" || /\s/.test(password)) throw Error("SMP_BOT_PASSWORD must not contain whitespace");
      config.utils = { ...config.utils, "auto-auth": { ...config.utils?.["auto-auth"], enabled: true, password } };
    }
    if (config.utils?.["auto-auth"]?.enabled && !config.utils["auto-auth"].password) throw new Error("Missing auto-auth password: " + id);
    const target = JSON.stringify([config.server.ip.toLowerCase(), config.server.port, config["bot-account"].username.toLowerCase()]);
    if (targets.has(target)) throw new Error("Duplicate server/account combination: " + id);
    targets.add(target);
    result.push({ id, config });
  }
  if (!result.length) throw new Error("Configure at least one enabled Minecraft server");
  return result;
}

// Only deployment environment variables enable the private bot. Never commit its hostname.
function getPrivateBotConfig(settings, env = process.env) {
  if (!env.PRIVATE_BOT_HOST?.trim()) return null;
  if (typeof env.PRIVATE_BOT_TOKEN !== "string" || !/^[!-~]{32,256}$/.test(env.PRIVATE_BOT_TOKEN)) {
    throw new Error("Private bot requires a strong PRIVATE_BOT_TOKEN (32+ printable non-space characters)");
  }
  const host = env.PRIVATE_BOT_HOST.trim();
  if (!/^[a-zA-Z0-9.-]+$/.test(host)) throw new Error("Invalid private bot hostname");
  const { servers, ...defaults } = settings;
  return getServerConfigs({...defaults, servers: [{
    id: "private-bot",
    name: "Private bot",
    server: {ip: host, port: env.PRIVATE_BOT_PORT || 25565,
      version: env.PRIVATE_BOT_VERSION ?? "1.21.11", "physics-enabled": false, "try-creative": false},
    "bot-account": {username: "unnamed", type: "offline", password: ""},
    position: {enabled: false},
    utils: {"auto-auth": {enabled: false, password: ""}, "anti-afk": {enabled: false},
      "chat-messages": {enabled: false}, "auto-reconnect": true},
    movement: {enabled:true, "circle-walk":{enabled:false}, "random-jump":{enabled:false},
      "look-around":{enabled:true,interval:5000}},
    modules: {avoidMobs:false, combat:false, beds:false, chat:false},
    discord: {enabled:false},
    chat: {respond:false}
  }]}, {})[0];
}

module.exports = { getServerConfigs, getPrivateBotConfig };
