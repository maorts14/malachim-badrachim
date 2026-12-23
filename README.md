<p align="center"><img src="assets/banner.svg" alt="Rescue Alert System" width="100%"></p>

<h1>🚑 rescue-alert-system</h1>

<p>
A real-time, location-based volunteer alert system for emergency response.
Built as an <strong>MIT open-source project</strong> for Malachim Badrachim (מלאכים בדרכים), a volunteer initiative focused on helping people in urgent situations on the road and beyond.
</p>

<p>
<strong>Anyone is welcome to clone, use, fork, or adapt this project</strong> to build their own rescue alert system.
</p>

<p>
<strong>Project story:</strong> <a href="https://simonhost.navonsimon.com/blog/building-rescue-alert-system">Architecture and product case study</a> ·
<strong>More work:</strong> <a href="https://simonhost.navonsimon.com/work">16 production projects</a>
</p>
<img width="1024" height="1536" alt="83d6579f-71af-462e-b149-25ca4b15de6b" src="https://github.com/user-attachments/assets/be974be4-5087-4399-b31f-2f231d6860a4" />
<img width="1024" height="1536" alt="8d92784f-2e64-414e-9b5f-ee2e6ee6b678" src="https://github.com/user-attachments/assets/09b88947-761c-4447-8f66-fcd1a0bc6ad7" />
<img width="1536" height="1024" alt="ChatGPT Image May 24, 2026, 03_15_59 PM" src="https://github.com/user-attachments/assets/56f93486-e23c-4d2c-998b-fd9ba7a32dcd" />



<hr>

<h2>🚨 Overview</h2>

<p>
When an incident occurs, the dispatcher can review volunteers by their last reported distance and self-reported availability, then select whom to alert.
</p>

<hr>

<h2>⚙️ Core Features</h2>

<ul>
  <li>Volunteer registration and availability status</li>
  <li>Real-time or recent location tracking</li>
  <li>Incident creation by dispatcher/admin</li>
  <li>Distance and availability filters for dispatcher-selected volunteers</li>
  <li>Push notifications to nearby responders</li>
  <li>Accept / decline response flow</li>
  <li>Responder tracking and coordination</li>
</ul>

<hr>

<h2>🧠 How It Works</h2>

<ol>
  <li>A dispatcher creates an alert with a location</li>
  <li>The dispatcher reviews nearby volunteers and selects responders</li>
  <li>Notifications are sent to selected responders</li>
  <li>Volunteers can accept or decline the alert</li>
  <li>Responders are tracked and coordinated by the system</li>
</ol>

<hr>

<h2>🛠 Tech Stack</h2>

<ul>
  <li><strong>Backend:</strong> Django + Django REST Framework</li>
  <li><strong>Database:</strong> PostgreSQL + PostGIS</li>
  <li><strong>Admin Panel:</strong> React 19 + TypeScript + Vite (web dispatcher dashboard)</li>
  <li><strong>Mobile App:</strong> Flutter</li>
  <li><strong>Notifications:</strong> Firebase Cloud Messaging (FCM)</li>
  <li><strong>Live push-to-talk:</strong> LiveKit (self-hosted)</li>
  <li><strong>Infrastructure:</strong> Docker + Docker Compose</li>
</ul>

<hr>

<h2>🚀 Getting Started</h2>

<h3>Authentication configuration</h3>
<p>
Responder accounts are Django accounts. The Flutter app uses Django JWT access
and refresh tokens; the dispatcher web app uses Django's CSRF-protected session
cookie. Firebase Messaging is used only for push delivery.
</p>
<p>
To enable password-reset emails, set <code>DEFAULT_FROM_EMAIL</code>, configure
Django's email backend for the deployment, and set <code>PASSWORD_RESET_URL</code>
to a URL template containing <code>{uid}</code> and <code>{token}</code>. The
mobile app accepts <code>rescuealert://reset-password/{uid}/{token}</code> on
Android and iOS; use that template unless a production universal/app-link
domain is configured.
</p>

<p>
The project is containerized with Docker to make local setup simpler and more consistent across development environments.
</p>

<h3>Prerequisites</h3>
<ul>
  <li>Git</li>
  <li>Docker</li>
  <li>Docker Compose</li>
</ul>

<p><strong>PostgreSQL with PostGIS is required in every environment.</strong>
SQLite is unsupported: local development, tests, and production all use the
PostGIS service supplied by Docker Compose.</p>

<h3>Local Setup</h3>

<pre>
git clone https://github.com/ShimonNavon/rescue-alert-system.git
cd rescue-alert-system
.\scripts\dev.ps1 up
</pre>

<p>
The supported local-development path starts PostGIS, Redis, the Django backend,
and the Vite admin panel together. Follow <a href="DEVELOPMENT.md">DEVELOPMENT.md</a>
for the one-time local configuration, status, shutdown, reset, and mobile-app
commands.
</p>

<h3>Local dispatcher login</h3>

<p>
For the bundled local development database, sign in to the dispatcher panel at
<code>http://localhost:5173</code> with:
</p>

<ul>
  <li><strong>Email:</strong> <code>qa_dispatcher@example.test</code></li>
  <li><strong>Password:</strong> <code>QaDispatcher2026!</code></li>
</ul>

<p>
These are local test credentials only. They must never be deployed to an
integration or production environment.
</p>

<h3>Run Migrations</h3>

<p>The container entrypoint already runs <code>migrate</code> and <code>collectstatic</code> on every start. To run them by hand:</p>

<pre>
docker compose exec backend python manage.py migrate
</pre>

<h3>Database migration support</h3>

<p>
The current migration set is the supported baseline for fresh PostGIS databases.
Upgrade paths from the project's historic migration chains are not supported yet.
Because the application has not been deployed, local development databases may be
recreated from scratch when adopting this baseline. Do not rely on
<code>migrate</code> to convert a database created by an earlier migration history.
</p>

<h3>Service URLs</h3>

<ul>
  <li><strong>Backend API:</strong> <code>http://localhost:8004</code> (Daphne on port 8000 inside the container)</li>
  <li><strong>Admin Panel:</strong> <code>http://localhost:5173</code></li>
  <li><strong>API docs:</strong> <code>http://127.0.0.1:8004/api/docs/</code></li>
</ul>

<hr>

<h2>🖥 Admin Panel</h2>

<p>
The <code>admin-panel/</code> folder contains a React + TypeScript web dashboard for dispatchers and operators. It connects to the same Django API and provides views for managing alerts, monitoring volunteer locations on a map, group messaging, and push-to-talk.
</p>

<h3>Run standalone</h3>

<pre>
cd admin-panel
npm install
cp .env.example .env
npm run dev
</pre>

<p>Available at <code>http://localhost:5173</code>. See <a href="admin-panel/README.md">admin-panel/README.md</a> for full documentation.</p>

<h3>Run with Docker Compose</h3>

<p>For local work, use <code>.\scripts\dev.ps1 up</code> after completing the
configuration in <a href="DEVELOPMENT.md">DEVELOPMENT.md</a>. The root Compose
file is production-oriented; it leaves the Vite server out by default because
nginx serves the built panel in production.</p>

<hr>

<h2>🚢 Production Deployment</h2>

<p>
The mobile session migration requires existing mobile users to sign in again;
previously issued mobile JWTs do not contain a revocable session identifier.
After deployment, schedule <code>python manage.py prune_mobile_sessions</code>
to delete expired session records. Online logout revokes all application JWTs
issued for that login. Offline logout keeps the old refresh token in platform
secure storage until the app can submit a revocation; the server cannot revoke
it while the device is disconnected. The app retries on launch, resume,
connectivity changes, and periodically while it runs. Voice credentials already
issued by LiveKit are separate.
</p>

<p>
The stack runs on <code>debian01</code> under <code>/srv/rescue-alert-system</code>. Host nginx (port 80, TLS terminated at Cloudflare) proxies <code>/api/</code> and <code>/admin/</code> to <code>127.0.0.1:8004</code> and serves the built admin panel from <code>admin-panel/dist</code>.
</p>

<p>
Live push-to-talk is a separate self-hosted LiveKit service. Configure its public
<code>wss://</code> URL and API credentials as <code>LIVEKIT_URL</code>,
<code>LIVEKIT_API_KEY</code>, and <code>LIVEKIT_API_SECRET</code> in the backend
environment. Django only issues 15-minute, group-scoped room tokens; it does
not store or replay PTT audio. See <a href="DEVELOPMENT.md">DEVELOPMENT.md</a>
for local development.
</p>

<p>
Set <code>LIVEKIT_INTERNAL_URL</code> to a LiveKit API address reachable from
the backend when the public URL is not reachable there. Configure the LiveKit
server with <code>room.auto_create: false</code> (as in
<code>livekit.local.yaml</code>); the backend explicitly creates the current
room before issuing a token. This setting is required on every LiveKit server
for rooms retired by account or role changes to stay closed. Removing a group
member keeps the room open for everyone else and attempts to disconnect the
removed member after saving the change. This attempt is best effort; a removed
member can reconnect with an unexpired cached voice token, and cannot obtain a
new token unless authorized again. Issuing a token requires the backend to reach
LiveKit; a group membership change can succeed if LiveKit is unavailable.
Demoting or deleting a dispatcher profile through the profile API also retires
rooms that the dispatcher could access only because of their role. These changes
can take longer when many rooms are affected, and may disconnect participants
even if a later room operation fails and the database change is rolled back.
Django admin account deactivation and deletion also retire the affected rooms,
including for bulk deletion. Direct database changes to accounts, roles, or
memberships do not run this workflow and must not be used to revoke voice access.
Run <code>python manage.py check_voice_security</code> from the backend
environment to check the configured LiveKit endpoint; see
<a href="DEVELOPMENT.md">DEVELOPMENT.md</a> for public endpoint checks and limits.
</p>

<pre>
git pull
docker compose up -d --build            # backend + db only, no dev profile
docker compose run --rm --no-deps admin-panel \
    sh -c "npm ci && npm run build"     # refresh admin-panel/dist for nginx
</pre>

<p>
<strong>The admin panel build is not automatic.</strong> <code>dist/</code> is gitignored, so a <code>git pull</code> alone leaves nginx serving the previous build — rebuild it whenever <code>admin-panel/</code> changes.
</p>

<h3>Required nginx location</h3>

<p>
The server block needs a <code>/static/</code> location, otherwise Django admin and DRF static files fall through to the SPA's <code>try_files … /index.html</code> and the admin renders unstyled:
</p>

<pre>
location /static/ {
    proxy_pass http://127.0.0.1:8004;
    include /etc/nginx/snippets/proxy.conf;
}
</pre>

<p>
HTTPS enforcement (<code>SECURE_SSL_REDIRECT</code>, HSTS) stays off until the shared <code>proxy.conf</code> snippet stops overwriting Cloudflare's <code>X-Forwarded-Proto</code> — see the comment in <code>backend/config/settings.py</code>.
</p>

<hr>

<h2>🤝 Contributing</h2>

<p>
Contributions are welcome. If you want to improve the system, fix bugs, add features, or adapt it for your own organization, feel free to open an issue or submit a pull request.
</p>

<p>
There is also a WhatsApp group for active developers who want to help build the project.
</p>

<hr>

<h2>📚 Documentation</h2>

<p>
For deeper technical and project documentation, see the project Wiki.
</p>

<hr>

<h2>📄 License</h2>

<p>
This project is licensed under the MIT License.
</p>
<!-- test webhook -->
