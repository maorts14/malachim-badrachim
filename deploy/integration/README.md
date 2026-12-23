# Integration deployment

The integration stack runs at `https://integration.roadangels.work` on the
shared OVH VPS. It has isolated PostGIS and Redis volumes and uses images from
GHCR; it never builds application source on the VPS.

## One-time VPS preparation

1. Create the Docker network shared with the existing Caddy container:
   `docker network create rescue-alert-edge`.
2. Attach the shared Caddy service to that network and add
   `Caddyfile.fragment` to its Caddyfile. Reload Caddy only after validating
   its configuration.
3. Create `/opt/rescue-alert-system-integration`, copy this deployment
   directory's runtime files there, and create `.env` from
   `.env.integration.example` with real secrets. Keep `.env` mode `600`.
4. Put the integration Firebase service account at
   `secrets/firebase-service-account.json` with mode `600`.
5. Point the A records for `integration.roadangels.work` and
   `livekit.integration.roadangels.work` to the VPS. Open TCP 80/443, TCP
   7881, and UDP 50000-50100.
6. Log the VPS into GHCR with a read-only packages token, then install and
   enable `rescue-alert-integration.service`.

## Database safety

Run `sh ./deploy/integration/backup-database.sh` before any schema-changing
release. Django migrations run automatically at backend startup. Roll back an
image only when the applied migrations remain compatible with the old code.

## Verification

After deployment, confirm `https://integration.roadangels.work/api/health/`
returns `{"status":"ok"}` and run `python manage.py check_voice_security`
inside the backend container.
