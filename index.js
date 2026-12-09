"use strict";
console.log("[Startup] Node " + process.version);
process.on("uncaughtExceptionMonitor", (err, origin) => {
  console.error("[Fatal " + origin + "]", err.stack || err);
});
const express = require("express");
const readline = require("readline");
const { getServerConfigs } = require("./server-config");
const { createSession } = require("./session");
const settings = require("./settings.json");
const backup = require("./backup").createBackupService();

const sessions = getServerConfigs(settings).map(({id, config}) => createSession(config, id));
const app = express();
app.use(express.json());
app.get("/ping", (req, res) => res.send("pong"));
app.get("/api/backup", (req, res) => res.json(backup.status()));
app.get("/api/servers", (req, res) => res.json(sessions.map(s => s.status())));
const escape = value => String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function overview(req, res) {
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>UNNAMED AFK MC Bot</title><style>
  *{box-sizing:border-box}body{font:15px system-ui,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:32px 20px}main{max-width:850px;margin:auto}h1{margin-bottom:5px}p{color:#8b949e}#servers{display:grid;grid-template-columns:repeat(auto-fit,minmax(245px,1fr));gap:14px;margin:26px 0}.card{border:1px solid #30363d;border-radius:12px;background:#161b22;padding:20px}.card h2{font-size:19px;margin:0 0 8px}.status{font-weight:700}.online{color:#3fb950}.offline{color:#f85149}.controls{display:flex;gap:10px;flex-wrap:wrap}a,button{font:inherit;color:#c9d1d9;border:1px solid #30363d;border-radius:8px;background:#21262d;padding:9px 12px;text-decoration:none;cursor:pointer}button:hover,a:hover{background:#30363d}button:disabled{opacity:.45;cursor:default}small{color:#8b949e}</style></head><body><main><header><h1>UNNAMED AFK MC Bot</h1><p>Multi-server control panel &middot; <span id="count">Connecting...</span></p></header><div id="servers">${sessions.map(s=>{const d=s.status();return '<section class="card" id="card-'+d.id+'"><h2>'+escape(d.name)+'</h2><p>'+escape(d.host)+':'+d.port+' &middot; '+escape(d.username)+'</p><p class="status offline">Connecting...</p><p class="details"></p><div class="controls"><button data-action="start">Start</button><button data-action="stop">Stop</button><a href="/servers/'+d.id+'/">Dashboard</a><a href="/servers/'+d.id+'/logs">Logs</a></div></section>'}).join("")}</div><section class="card"><h2>World backups</h2><p id="backup-status">Loading backup status...</p><p id="backup-detail"></p></section><small>Each server runs independently. Refreshes every 5 seconds.</small><p id="notice" role="status"></p></main><script>
  async function refresh(){try{const response=await fetch('/api/servers');if(!response.ok)throw Error('Status unavailable');const data=await response.json();document.getElementById('count').textContent=data.filter(s=>s.connected).length+' / '+data.length+' connected';for(const s of data){const card=document.getElementById('card-'+s.id);const status=card.querySelector('.status');status.textContent=s.connected?'Connected':s.running?'Disconnected / connecting':'Stopped';status.className='status '+(s.connected?'online':'offline');card.querySelector('.details').textContent='Reconnect attempts: '+s.reconnectAttempts;card.querySelector('[data-action=start]').disabled=s.running;card.querySelector('[data-action=stop]').disabled=!s.running;}}catch(e){document.getElementById('count').textContent='Status unavailable';}}
  document.getElementById('servers').addEventListener('click',async e=>{const action=e.target.dataset.action;if(!action)return;const id=e.target.closest('.card').id.slice(5);try{e.target.disabled=true;const res=await fetch('/servers/'+id+'/'+action,{method:'POST'});const data=await res.json();document.getElementById('notice').textContent=data.msg|| (data.success?'Updated':'Request failed');}catch(err){document.getElementById('notice').textContent=err.message;}finally{await refresh();}});
  async function refreshBackup(){try{const r=await fetch("/api/backup");const b=await r.json();document.getElementById("backup-status").textContent=b.status;document.getElementById("backup-detail").textContent="Last: "+(b.lastSuccess?new Date(b.lastSuccess).toLocaleString():"—")+" | Next: "+(b.nextBackup?new Date(b.nextBackup).toLocaleString():"—")+" | Retained: "+(b.retained??"—")+"/"+(b.keep??"—");}catch(e){document.getElementById("backup-status").textContent="Status unavailable";}} refresh();refreshBackup();setInterval(refresh,5000);setInterval(refreshBackup,5000);
  </script></body></html>`);
}
app.get("/all", overview);
if (sessions.length > 1) app.get("/", overview);
for (const session of sessions) {
  app.use("/servers/" + session.status().id, session.router);
}
// Preserve original endpoints for the first configured server.
app.use("/", sessions[0].router);

const rawPort = process.env.PORT || process.env.SERVER_PORT || "5000";
const port = Number(rawPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Invalid HTTP port: " + rawPort);
}
console.log("[Startup] Configured " + sessions.length + " Minecraft sessions; HTTP port " + port);
const httpServer = app.listen(port, "0.0.0.0", () => {
  console.log("[Panel] Listening on port " + port);
  backup.start();
  for (const session of sessions) {
    try {
      console.log("[Startup] Starting " + session.status().id);
      session.start();
    } catch (err) {
      console.error("[Startup] Session " + session.status().id + " failed:", err.stack || err);
      try { session.stop(); } catch (_) {}
    }
  }
});
httpServer.on("error", err => {
  console.error("[Panel] Failed to listen on port " + port + ":", err.stack || err);
  process.exitCode = 1;
  shutdown(1);
});

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
rl.on("line", line => {
  const trimmed = line.trim();
  if (trimmed === "servers") return console.table(sessions.map(s => s.status()));
  const match = /^@([^ ]+)\s+(.+)$/.exec(trimmed);
  if (match) {
    const session = sessions.find(s => s.status().id === match[1]);
    if (!session) return console.log("Unknown server: " + match[1]);
    session.handleLine(match[2]);
  } else if (sessions.length === 1) sessions[0].handleLine(trimmed);
  else console.log("Use @<server-id> <command> or servers.");
});
let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  backup.stop();
  for (const session of sessions) session.stop();
  rl.close();
  httpServer.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 5000).unref();
}
process.once("SIGINT", () => shutdown());
process.once("SIGTERM", () => shutdown());
