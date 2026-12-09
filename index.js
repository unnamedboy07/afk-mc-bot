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
// Public informational pages for OAuth branding; no bot controls or credentials.
const informationPages = {
  "/about": ["Konoha SMP Backup", '<p>Konoha SMP Backup (UNNAMED AFK MC Bot) is a privately operated Minecraft Java server utility. Its optional backup feature copies selected server world files over SFTP, compresses them, and saves verified archives in the operator\'s Google Drive. The operator can configure automatic rotation of old backups.</p><p>Source code: <a href="https://github.com/unnamedboy07/afk-mc-bot">UNNAMED AFK MC Bot</a>.</p>'],
  "/privacy": ["Privacy policy", '<p>Effective December 9, 2026.</p><h2>Data accessed and purpose</h2><p>The optional Google Drive integration uses OAuth with the drive.file scope to create and locate its backup folder, upload Minecraft world archives, check archive metadata and checksums, and delete older archives managed by the application. World archives may contain player identifiers, inventory and gameplay data stored by Minecraft. The operator selects the world files to be backed up.</p><h2>Storage and sharing</h2><p>Google OAuth credentials and SFTP credentials are configured as private deployment environment variables. The application temporarily processes archives on its hosting service and uploads them to the authorized Google account. It does not intentionally sell Google user data, use it for advertising, or transfer it to third parties other than the services required to perform the requested backup. The hosting provider and Google process data to provide their respective services.</p><h2>Retention and deletion</h2><p>Temporary backup files are cleaned up after each attempt. Verified archives are retained according to the configured rotation count (six by default); failed or unverified archives may require manual cleanup. The operator may disable backups, remove credentials, revoke authorization in Google Account settings, and delete backup files from Google Drive.</p><h2>Google API data</h2><p>Use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including its Limited Use requirements.</p><h2>Contact</h2><p>Contact the maintainer through the <a href="https://github.com/unnamedboy07/afk-mc-bot">project repository</a>. Do not publish credentials or private world data in public issues.</p>'],
  "/terms": ["Terms of use", '<p>This privately operated utility is provided as-is under its MIT license. Use it only with servers and Google accounts you are authorized to access. The operator is responsible for credential security, storage limits, compliance with hosting policies and testing backup restoration. A live SFTP copy may not represent a consistent Minecraft snapshot; uninterrupted backup operation and recoverability are not guaranteed.</p><p>See the <a href="/privacy">privacy policy</a> for data handling and deletion.</p>']
};
for (const [url, [title, body]] of Object.entries(informationPages)) {
  app.get(url, (req, res) => res.type("html").send('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+title+' | UNNAMED</title><style>body{font:16px/1.7 system-ui,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:40px 20px}main{max-width:760px;margin:auto}a{color:#79c0ff}nav{display:flex;gap:20px;flex-wrap:wrap;margin-top:32px}h1,h2{line-height:1.3}</style><main><h1>'+title+'</h1>'+body+'<nav><a href="/about">Homepage</a><a href="/privacy">Privacy policy</a><a href="/terms">Terms of use</a></nav></main></html>'));
}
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
