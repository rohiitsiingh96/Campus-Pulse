<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/e4bd7c0d-3af6-41b9-b99c-d2d71f3ca35e

## Run Locally

**Prerequisites:** Node.js

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env`. Set `ADMIN_PASSWORD` to a unique password of at least 16 characters, and `AUTH_PEPPER` to a random secret of at least 32 characters. For example, generate the pepper with `openssl rand -hex 32`. Never commit `.env` or share these secrets.
3. Run `npm run dev` and open http://localhost:3000.

The admin ID defaults to `admin` and can be changed with `ADMIN_LOGIN_ID`. Sign in from the sidebar below Developer. An admin registers each club with its name, an ID in `CUP123` format, and a six-digit numeric password. Club passwords are stored as salted, peppered hashes; the pepper must remain stable or existing club passwords will stop working. Admin and club sessions use server-side records and HttpOnly cookies. Clubs can delete only event posts created during their authenticated session; older posts without recorded ownership cannot be claimed automatically.

## Production

Run `npm run build`, then `npm start`. The build creates the frontend in `dist/` and compiles the server into `dist-server/`. Set `PORT` if the default port is unavailable.

Configure `DATABASE_PATH` and `UPLOAD_DIR` to point to private persistent storage on the hosting provider, and provide `ADMIN_LOGIN_ID`, `ADMIN_PASSWORD`, and `AUTH_PEPPER` through the host's secret manager. Production startup requires a strong admin password and pepper. Use a clean production database, not the tracked development database. Terminate HTTPS at a trusted proxy and prevent direct public access to the Node server port. The default local paths are suitable for development, but production data and uploaded posters need persistent storage. A multi-instance deployment needs shared database and image storage rather than per-instance local files.

### Low-cost single-VM deployment

For a small, single-instance launch, keep the app, SQLite database, and uploads on one Compute Engine VM. Do not add Cloud SQL, a load balancer, Cloud NAT, or a second app instance. The included `deploy/campus-pulse.service` and `deploy/Caddyfile` are templates for systemd and Caddy; replace the example domain before using them.

Google Cloud's Always Free Compute Engine allowance applies only to an eligible `e2-micro` in `us-west1`, `us-central1`, or `us-east1`, and includes limited standard-disk and outbound-data usage. It is not a guaranteed zero-cost hosting plan: an in-use external IPv4 address is billed (currently about $3.65/month if used all month), and traffic beyond the 1 GB/month free outbound allowance, backups, taxes, and other resources can add charges. A domain name is also a separate cost. The US region may be slower for visitors in India. Check the current [Compute Engine Free Tier limits](https://cloud.google.com/free/docs/free-cloud-features) and [network pricing](https://cloud.google.com/vpc/network-pricing) before creating resources. Billing budgets send alerts; they do not cap spending. If ₹2,000 is a hard limit, monitor usage and do not create extra resources.

1. Create a VM in an eligible region with a standard persistent disk no larger than the current free allowance. Enable only HTTP and HTTPS ingress; restrict SSH to your IP or use Identity-Aware Proxy. Do not expose port `3000`.
2. Install an active Node.js LTS release and Caddy. Create a dedicated `campus-pulse` system user and install the app under `/opt/campus-pulse`, readable by that user. The systemd unit creates `/var/lib/campus-pulse` with the correct ownership.
3. Clone the repository as `campus-pulse`, then run `npm ci`, `npm run build`, and `npm prune --omit=dev` in `/opt/campus-pulse`. Keep the `.git` working tree clean of `.env`, databases, and uploads.
4. Create `/etc/campus-pulse/campus-pulse.env` with `ADMIN_LOGIN_ID`, a new `ADMIN_PASSWORD` (at least 16 characters), and a new random `AUTH_PEPPER` (at least 32 characters). Do not use any credentials previously shared in chat. Set the file owner to `root:campus-pulse` and permissions to `640`; keep the values in a password manager.
5. Copy `deploy/campus-pulse.service`, `deploy/campus-pulse-backup.service`, and `deploy/campus-pulse-backup.timer` into `/etc/systemd/system/`. Run `sudo systemctl daemon-reload`, then `sudo systemctl enable --now campus-pulse.service campus-pulse-backup.timer`. The app unit keeps the Node port on loopback and stores the database and uploaded posters in `/var/lib/campus-pulse`. If Node is not installed at `/usr/bin/node`, update `ExecStart` in the service file.
6. Point your domain's DNS A record at the VM, edit `/etc/caddy/Caddyfile` using `deploy/Caddyfile` as a template, then reload Caddy. Caddy obtains and renews HTTPS certificates automatically. Keep the Node port blocked in the cloud firewall.
7. Enable the included daily backup timer. These backups stay on the VM's disk and do **not** protect against disk loss; periodically copy a backup to a separate location. Register clubs only after setting the production secrets and starting with the clean production database.
8. Verify `https://your-domain.example/api/health`, admin login, club registration/login, event posting, and poster upload. Check VM memory, outbound traffic, and the Cloud Billing cost breakdown during the first weeks.

The app listens on `127.0.0.1` by default in production. Set `TRUST_PROXY=loopback` only when it is behind a local reverse proxy such as the included Caddy setup. In development, it keeps the existing `0.0.0.0` listener.
