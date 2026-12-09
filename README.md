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


## Automatic SFTP world backups to Google Drive

Optional; disabled unless BACKUP_ENABLED=true. This service runs alongside the bots, independently of their connection state. It streams the configured world folders (or server-generated snapshot files) over authenticated SFTP through gzip compression into resumable Google Drive upload requests, verifies the returned size and MD5, then removes the oldest managed archives. It holds a bounded upload chunk in memory instead of creating a full temporary world or archive on disk. It never writes to the Minecraft server. One instance per backup job is supported; do not run duplicate deployments against the same job folder simultaneously.

### Setup

1. Obtain the SFTP host, port, username, password and trusted SHA256 host key fingerprint from your Minecraft host. Confirm the exact world paths using an SFTP client. Include all dimension folders if your server stores them separately. Alternatively, specify an already-created consistent server-side snapshot archive as the source path.
2. In Google Cloud, enable Google Drive API, create an OAuth client (Web application with redirect URI https://developers.google.com/oauthplayground), and configure the OAuth consent screen. For unattended operation, use a production OAuth consent configuration rather than a seven-day testing refresh token. In OAuth Playground, select your own OAuth credentials, authorize scope https://www.googleapis.com/auth/drive.file using your Google account, and exchange the authorization code for tokens. Store the refresh token, client ID and client secret privately.
3. In your hosting dashboard set the environment variables shown in .env.example, including BACKUP_ENABLED=true. Do not put any credentials in settings.json or GitHub. The application creates its own folder in your Google Drive called UNNAMED Minecraft Backups - <job>. No full-Drive scope is required.
4. Ensure the deployment has outbound access to your SFTP server and Google APIs, enough RAM for the bots, file list and streaming buffers, and sufficient Google Drive storage for retention plus one new upload. The backup does not need full-world temporary disk space. The app checks the last upload timestamp from Drive on startup and attempts a backup when due, then every three hours; failures retry after 15 minutes. Check /api/backup or the dashboard for live source progress, uploaded bytes acknowledged by Drive, average speeds, remaining source bytes, and estimated time. Compressed upload percentage and remaining upload bytes are known only once gzip has finished producing data. The service logs progress during transfers roughly every 15 seconds. Existing BACKUP_TEMP_DIR settings are no longer used.

Six archives are retained by default to provide five three-hour intervals (15 hours between the oldest and newest successful backups). Set BACKUP_KEEP=5 for five archives (12 hours between newest and oldest, with the oldest approaching 15 hours before the next rotation). A failed backup never triggers retention deletion. Retention operates only on tagged files created by this application in its managed folder. No live consistency guarantee is possible with a raw SFTP copy: Minecraft may write while files are copied. A server-generated snapshot or a properly quiesced server is recommended for reliable restores. The service checks for detectable per-file changes and retries failures, but this cannot guarantee a globally consistent world. Download and test restoring a backup to a separate server before relying on it. To restore, stop the destination Minecraft server, extract the archive, and restore the matching world folders using your hosting panel or SFTP. The archive does not include plugins/configuration unless explicitly listed as sources.
