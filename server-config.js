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

module.exports = { getServerConfigs };
