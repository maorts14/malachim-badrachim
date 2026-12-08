# Local development

The first local environment uses the `rescue-alert-system-local` Firebase
project and an isolated PostGIS database. It does not access the production
Firebase project or production database.

PostGIS is mandatory for this application. SQLite is unsupported, including
for local development and tests.

## One-time setup

1. Copy `.env.local.example` to `.env.local` and choose a local-only database
   password and Django secret.
2. Copy `admin-panel/.env.development.local.example` to
   `admin-panel/.env.development.local`, then add
   the local Firebase web-app values from Firebase Console.
3. Copy `mobile/.env.local.example` to `mobile/.env.local`, then add a Mapbox
   token authorized for local development.
4. Place the local Firebase Admin service account at
   `backend/firebase-service-account.json`. The file must belong to
   `rescue-alert-system-local`; it is mounted read-only and is ignored by Git.
5. Keep the local Android `google-services.json` at
   `mobile/android/app/google-services.json`.

## Start the backend, database, and admin panel

```powershell
.\scripts\dev.ps1 up
```

This is the supported local-development entry point. It starts PostGIS, Redis,
LiveKit in development mode, the Django API, and the Vite admin panel. It is deliberately separate from the
root `docker-compose.yml`, which is production-oriented and does not start a
long-lived Vite development server by default.

Use the helper commands below for the rest of the local lifecycle:

```powershell
.\scripts\dev.ps1 status  # show container state and health
.\scripts\dev.ps1 down    # stop the local stack
.\scripts\dev.ps1 reset   # delete local Docker volumes, then start again
```

`reset` permanently removes the local PostGIS and admin-panel Docker volumes.
It never touches remote environments, but it does delete local development
data.

- API: `http://localhost:8004/api/`
- Admin panel: `http://localhost:5173/`
- Postgres (host only): `127.0.0.1:15432`
- Live PTT (host only): `ws://localhost:7880`

## Live push-to-talk

PTT is a LiveKit room per operational group. The backend issues a short-lived,
group-scoped token; audio is streamed directly between clients through LiveKit
and is never uploaded to Django or stored as a message.

The local LiveKit service uses the development credentials already present in
`.env.local.example`. For Android emulator PTT testing, set `LIVEKIT_URL` in
the backend's `.env.local` to `ws://10.0.2.2:7880` and restart the backend.
Switch it back to `ws://localhost:7880` when testing the browser admin panel.
For a physical device, use the computer's reachable LAN address instead.

Production needs a publicly reachable, TLS-enabled LiveKit deployment. Set
`LIVEKIT_URL` to its `wss://` URL and set `LIVEKIT_API_KEY` and
`LIVEKIT_API_SECRET` to that server's credentials. Set `LIVEKIT_INTERNAL_URL`
to the API address reachable from Django. Configure LiveKit with
`room.auto_create: false`, and do not use local development credentials
outside local development.

Run the following from the repository root to check the local service:

```powershell
docker compose -f docker-compose.local.yml exec -T backend python manage.py check_voice_security
```

For production, run `python manage.py check_voice_security` in the backend
environment. If the public signal endpoint is reachable from the backend, pass
`--signal-url wss://your-public-livekit-host` as well. The command creates and
deletes a uniquely named test room and checks that the selected signal endpoint
accepts that room but rejects an unknown one. Run it for each relevant endpoint;
a single check cannot prove every server behind a load balancer is configured
correctly. It does not test media delivery or physical-device connectivity.

## Local database migrations

The local backend applies the versioned Django migrations at startup. To inspect
the applied migrations without deleting data:

```powershell
docker compose -f docker-compose.local.yml exec -T backend python manage.py showmigrations alerts
```

## Dispatcher address lookup

The event form autocompletes an address after a short typing pause and offers
an explicit reverse lookup for a map point. Reverse results are accepted only
when their mapped point is
within 200 metres of the selected coordinates, preventing a nearby-but-wrong
street from being saved as the event address.

Autocomplete uses Mapbox Geocoding v6, which is appropriate for live search.
Set `GEOCODER_MAPBOX_ACCESS_TOKEN` in the backend environment; the token stays
server-side and is not exposed in the dispatcher. `GEOCODER_PROVIDER=nominatim`
is retained only for explicit manual search, never autocomplete, because the
public Nominatim service forbids autocomplete traffic.

The mobile-session migration invalidates legacy mobile JWTs, so existing mobile
test accounts must sign in again. To remove expired mobile-session records, run
`python manage.py prune_mobile_sessions` in the backend environment; schedule
this command periodically in production. JWT session checks add a database read
to authenticated mobile requests. For offline logout the app retains the old
refresh token in platform secure storage and retries session revocation when it
can run online; it removes that token after the server accepts the request.
Existing device registrations are linked to a session when the app next
registers them. Legacy registrations without that link cannot be removed by a
deferred session revocation. Notifications already queued by FCM may still be
delivered, and already issued LiveKit voice tokens have a separate lifecycle.

## Run the Android app

## Local test volunteer account

For a repeatable phone-test login, first start the local development services,
then run:

```powershell
.\tool\create-local-test-volunteer.ps1
```

The script creates the account if it does not exist, or resets that same account
if it does. It always leaves the account enabled, assigned to the normal
volunteer role, and unavailable until the person using the phone explicitly
marks themselves available in the app.

| Field | Default value |
| --- | --- |
| Email | `phone.volunteer@local.test` |
| Password | `RescueTest2026!` |

Pass `-Email`, `-Password`, or `-DisplayName` to use a different local test
identity. These are development-only credentials; never use them outside the
local environment.

### What self-registration creates

Registering through the mobile app calls the public registration endpoint. It
creates an enabled account with the normal `user` role, which the app labels as
**Volunteer**. Self-registration cannot create a manager or emergency
dispatcher. Those roles are assigned through the account-management workflow.

For an Android emulator:

```powershell
cd mobile
flutter run --dart-define=ENV=local
```

`mobile/.env.local` uses `10.0.2.2`, which Android emulators resolve to the
host computer. Use the named-build workflow below for physical devices; do not
edit that emulator configuration for a phone.

The local Firebase configuration currently supports Android only. Generate and
add separate local FlutterFire configuration before running iOS, macOS, Windows,
or web locally.

## Build an Android APK for a named environment

Use the mobile build script for distributable APKs. It bakes exactly one
configuration into an APK and names the resulting artifact accordingly:

```powershell
cd mobile
.\tool\build-android.ps1 -Environment development
```

The supported names are `development`, `integration`, and `production`.
Development uses the committed emulator configuration. Before integration or
production can be built, copy the matching `config\*.json.example` file to
`config\*.json` and set its real HTTPS API endpoint and Mapbox token. Those
real-environment JSON files are deliberately ignored by Git.

For a Tailscale physical-device session, use the supplied startup script before
building. It detects the PC's current Tailscale IP and makes Django issue a
LiveKit URL using that same address:

```powershell
.\tool\start-tailscale-development.ps1
cd mobile
.\tool\build-android.ps1 -Environment development -ApiBaseUrl http://100.x.y.z:8004
```

That only configures the app's API destination. The backend and LiveKit server
must independently be configured to advertise addresses and media ports that
both phones can reach.
