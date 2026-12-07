"use strict";
function createLogger(id = "bot") {
  const logs = [];
  function addLog(...parts) {
    const message = parts.map(String).join(" ");
    const formatted = "[" + new Date().toLocaleTimeString() + "] [" + id + "] " + message;
    console.log(formatted);
    logs.push(formatted);
    if (logs.length > 300) logs.shift();
  }
  return { addLog, getLogs: () => logs.slice() };
}
module.exports = { createLogger, ...createLogger() };
