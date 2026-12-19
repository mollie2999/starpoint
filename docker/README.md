# Starpoint Docker + Public/LAN Android Private DNS (`dns.worldfp.com`)

Self-hosted Docker Compose stack for `duosii/starpoint` with:
- **`starpoint`**: Node 20 container serving Starpoint API + web panel (`127.0.0.1:8000` only)
- **`nginx`**: HTTP (`80`) and HTTPS (`443`) reverse proxy:
  - Game API (`na.wdfp.kakaogames.com/latest/api/index.php` ONLY — `/` returns `404` so the admin dashboard is never exposed)
  - CDN (`patch.wdfp.kakaogames.com` → `/patch/...`)
  - OpenAPI (`openapi-zinny3.game.kakao.com`, `openapi-zinny3.game.kakaogames.com`, `gc-openapi-zinny3.kakaogames.com` → `/openapi/...`)
  - Infodesk (`gc-infodesk-zinny3.kakaogames.com` → `/infodesk/...`)
  - `dns.worldfp.com/ca/` (public Root CA + Magisk zip downloads only; `/` returns `404`)
  - LAN-only dashboard on `starpoint.internal`, `192.168.1.116`, `192.168.240.1`, `localhost` (restricted to `127.0.0.1`, `192.168.1.0/24`, `192.168.240.0/24`)
  - Unknown hosts dropped silently (`444`)
- **`coredns`**: Split-horizon DNS-over-TLS (`853/tcp`) with a **Let's Encrypt** cert for `dns.worldfp.com`:
  - `lan` view (`192.168.1.0/24`, `192.168.240.0/24`, `127.0.0.0/8`) → returns `192.168.1.116`
  - external view (friends) → returns `82.64.242.65`
  - Returns empty `NOERROR` for `AAAA`/`HTTPS`/`SVCB` on redirected domains
  - Forwards all other queries to `1.1.1.1` / `8.8.8.8` (both verified TCP+UDP compatible on this ISP)
- **`certbot`**: Renews `dns.worldfp.com` via Cloudflare DNS-01 every 12h and syncs `dot.crt`/`dot.key` (`0644`) into `certs/dot/`

> Root CA private key stays in `certs/ca/starpoint-root-ca.key` (`0600`) and Cloudflare API token stays in `cloudflare/cloudflare.ini` (`0600` inside `0700` dir) — neither is mounted into `nginx` or `starpoint`.

## Port Forwarding Checklist (Router)

1. Reserve a static DHCP lease for this PC at **`192.168.1.116`**.
2. Forward **TCP only** to `192.168.1.116`:
   - `TCP 80` → `192.168.1.116:80` (HTTP CDN downloads + `/ca/`)
   - `TCP 443` → `192.168.1.116:443` (HTTPS game API / OpenAPI / Infodesk)
   - `TCP 853` → `192.168.1.116:853` (Android Private DNS / DoT)
3. Do **NOT** forward `8000` or port `53`.
4. Freebox note: if your IPv4 is shared (not full-stack), ports `80`/`443`/`853` require enabling **IPv4 full-stack** in your Freebox account settings.
5. Note: forwarding `853` exposes a DoT resolver; restrict it to friends' IPs at the router if practical.

## Connecting Devices

### Unrooted Android (friends or S20 Ultra without Magisk)
1. **Settings → Connections / Network → Private DNS → Private DNS provider hostname**:
   ```
   dns.worldfp.com
   ```
   Validates natively (Let's Encrypt cert — no root or CA install needed for Private DNS).
2. Clear World Flipper app data once, open it, **sign in as a Guest**, and tap **"Trust for this session"** when prompted for the certificate.

### Rooted S20 Ultra / Waydroid (optional system CA, skips prompts)
- Open `https://dns.worldfp.com/ca/` (or `http://192.168.1.116/ca/` on LAN), download **`starpoint-ca-magisk.zip`**, install in Magisk, reboot, and set Private DNS to `dns.worldfp.com`.
- On Waydroid without Magisk, install `certs/public/e7f4ef42.0` into `/var/lib/waydroid/overlay/system/etc/security/cacerts/e7f4ef42.0` (`0644`, `root:root`) and restart Waydroid.

## Renewing / Updating IP

- If `PUBLIC_IP` changes: update `dns.worldfp.com` in Cloudflare (gray cloud / DNS-only), update `PUBLIC_IP` in `.env`, and run `docker compose up -d --force-recreate coredns`.
- After `certbot` renews `dns.worldfp.com` (~every 60 days), run `docker compose restart coredns` (or add a host cron to restart `starpoint-dot` if the cert timestamp changes).
- Dashboard (local/LAN only): `http://localhost:8000` or `http://192.168.1.116/`.
- Restart Starpoint after modifying `/home/theo/starpoint-cdn`: `docker compose restart starpoint`.
