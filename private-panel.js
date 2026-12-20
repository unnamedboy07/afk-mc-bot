"use strict";
const {timingSafeEqual, createHash} = require("node:crypto");

function equal(a, b) {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

// The route exists independently of private bot configuration, so its unauthenticated
// response never indicates whether a private session is running.
function privateGate(token, now = Date.now) {
  const configured = typeof token === "string" && /^[!-~]{6,256}$/.test(token);
  // Shared limit also works behind a reverse proxy without trusting forwarded IPs.
  const maxFailures = 5, windowMs = 5 * 60 * 1000;
  let failures = 0, resetAt = 0;
  return (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.set("X-Frame-Options", "DENY");
    const auth = req.get("Authorization") || "";
    let supplied = "";
    if (/^Basic [A-Za-z0-9+/]+={0,2}$/i.test(auth) && auth.length < 1024) {
      supplied = Buffer.from(auth.slice(6), "base64").toString("utf8");
    }
    const t = now();
    if (t >= resetAt) { failures = 0; resetAt = 0; }
    if (failures >= maxFailures && auth) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((resetAt - t) / 1000))));
      return res.status(429).type("text").send("Too many login attempts. Try again later.");
    }
    if (!configured || !equal(supplied, "admin:" + token)) {
      if (auth) {
        if (failures === 0) resetAt = t + windowMs;
        failures++;
      }
      res.set("WWW-Authenticate", 'Basic realm="Operator", charset="UTF-8"');
      return res.status(401).type("text").send("Authentication required.");
    }
    failures = 0; resetAt = 0;
    // Reject cross-origin writes even when a browser has cached Basic credentials.
    if (!["GET","HEAD","OPTIONS"].includes(req.method)) {
      const site = req.get("Sec-Fetch-Site");
      const origin = req.get("Origin");
      if (site && site !== "same-origin" && site !== "none") return res.sendStatus(403);
      if (origin) {
        try {
          if (new URL(origin).host !== req.get("Host")) return res.sendStatus(403);
        } catch (_) { return res.sendStatus(403); }
      }
    }
    return next();
  };
}

function mountPrivatePanel(app, session, token) {
  const path = "/admin/bot";
  app.use(path, privateGate(token), session ? session.router : (req,res) => res.sendStatus(404));
}
module.exports = { privateGate, mountPrivatePanel };
