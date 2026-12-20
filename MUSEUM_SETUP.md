# Private Museum Studio on the existing AFK bot host

Museum Studio uses the SAME Node HTTP server, deployment and port as the bots. No new Node instance, package install or inbound port on Minecraft is needed. Requires the UNNAMED Museum Paper 26.4 plugin v1.1.0 with a successful /museum scan.

## Enable privately

On the existing Altare deployment's private environment variables, add:
- `STUDIO_TOKEN`: copy the 64 hexadecimal characters in the Minecraft server's `plugins/UNNAMEDMuseum/studio-token.txt`. Treat as a password.
- `RELAY_SECRET`: generate a separate random secret at least 32 characters long (e.g. `openssl rand -hex 32`). Must NOT equal STUDIO_TOKEN.

Never put these values or private images, museum geometry or server files into GitHub. If the variables are missing or invalid, the whole /museum route returns 404. The ordinary dashboard does not show a Museum Studio link. The static login page alone exposes no private data; each API call requires the token, and each bridge request requires the separate relay secret. Bots and backups are unchanged.

Pull/redeploy the updated repository and restart using the existing startup command. Use the same existing HTTPS bot hostname; do not expose this route over unencrypted public HTTP.

## Connect Minecraft

Edit the existing plugin config and restart the Minecraft server. Replace the example address with the actual HTTPS hostname of the bot dashboard. Leave the existing display cap intact.

```yaml
studio:
  mode: relay
  public-url: "https://YOUR-EXISTING-BOT-HOST/museum"
  relay-url: "https://YOUR-EXISTING-BOT-HOST/museum"
  relay-secret: "YOUR-SEPARATE-RELAY-SECRET"
```

Run /museum scan if not yet scanned, then /museum studio. The latter prints your private access link. Open it in the browser, select a floor and photo panel, upload an image, and Apply.

There is no extra port or proxy needed if the bot's existing HTTPS hostname is already reachable from Minecraft. If the existing bot only has HTTP, first arrange HTTPS on that same hostname; the Paper relay refuses ordinary remote HTTP. A configured host must permit outbound HTTPS to the bot's domain. The relay forwards requests and images in bounded memory without storing them on disk. Originals and map tiles stay on the Minecraft server. Keep both the Minecraft and hosting account access restricted.

If Studio reports that the plugin is disconnected, confirm both private secrets match the correct files/config, verify the Java server restarted with mode relay, and check its console for Studio relay reconnect messages. If the token leaks, regenerate studio-token.txt with the plugin stopped and update the Altare environment variable, then restart both. Use /museum studio to obtain the new link.

The public bot dashboard is not an authorization mechanism for Museum Studio. Never share the private link or secret. No pictures or location details are part of this source repository.
