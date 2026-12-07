# UNNAMED AFK MC Bot

A Mineflayer-based Minecraft Java Edition bot with a web dashboard and simultaneous connections to multiple servers. Run one Node.js application and manage each server independently.

## Features

- Connect to two or more Minecraft servers at the same time using separate client sessions.
- Share a default username and configuration, with per-server account, address, port, version and feature overrides.
- Independent reconnect backoff, start/stop controls, status, coordinates, logs and in-game command console.
- Existing movement, optional anti-AFK, authentication, combat, chat and Discord webhook features.
- Compatible with supported Java Edition protocol versions and server software, including Vanilla, Paper, Spigot and Bukkit. Modded servers and servers that prohibit bots may not accept connections.

## Requirements

- Node.js 22 or newer and npm.
- One or more reachable Minecraft Java Edition servers on which you have permission to run bots.
- A valid Minecraft account for online-mode servers. Offline authentication only works on servers that explicitly allow it.

## Installation

```sh
git clone https://github.com/unnamedboy07/afk-mc-bot.git
cd afk-mc-bot
npm ci
```

Edit `settings.json`. The top-level settings act as defaults for every server. The included two-server example uses local addresses; replace them with your actual addresses and ports. For example, replace the `servers` array with:

```json
[
  {
    "id": "survival",
    "name": "Survival SMP",
    "server": { "ip": "survival.example.com", "port": 25565 }
  },
  {
    "id": "parkour",
    "name": "Parkour",
    "server": { "ip": "parkour.example.com", "port": 25565 }
  }
]
```

Both sessions inherit the top-level `bot-account` username. To use different accounts, add a `bot-account` object to an individual server entry. For example, set `"bot-account": {"username": "OtherBot", "type": "offline"}` on a server that supports offline authentication. Microsoft authentication may require an interactive login; separate accounts may be required if simultaneous logins are rejected. A blank `server.version` enables version detection.

Add more entries for additional servers or set `"enabled": false` to skip one. Existing single-server configurations without a `servers` array still work. Do not commit real account passwords, authentication caches or webhook URLs to a public repository.

```sh
npm start
```

## Dashboard

Open `http://localhost:5000/` (or your deployment URL). With multiple configured servers, the overview displays all connection states and individual controls. The detailed dashboard and logs are available at `/servers/<id>/` and `/servers/<id>/logs`. The JSON overview is at `/api/servers`. The `PORT` environment variable changes the web port.

From the terminal, type `servers` to list sessions, or `@survival /list` to send a command to a specific server. Stopping a session cancels its reconnect timer without affecting other sessions.

## Deployment and responsible use

Run on a local computer, VPS, container or any Node.js hosting service with outbound Minecraft connectivity. Availability depends on your host and server policies; uninterrupted uptime is not guaranteed. The dashboard allows sending in-game commands and has no built-in authentication: keep it on a private network or behind an authenticated reverse proxy. Only run bots where authorized and respect server and hosting rules.

## License

Maintained and extended by **UNNAMED** ([@unnamedboy07](https://github.com/unnamedboy07)). Released under the MIT License; original copyright and permission notices are retained in [LICENSE](LICENSE).

### Stationary mode

For servers where a bot should remain at its spawn location, set `"physics-enabled": false` inside the server object and disable `position.enabled`, `movement.enabled`, `utils.anti-afk.enabled`, and movement-dependent modules for that server. The bundled Mineflayer release also uses a protocol-aware movement packet compatibility shim for Java 1.21.2 and later. This does not add support for otherwise unsupported protocol versions.
