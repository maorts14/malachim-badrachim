# Rescue Alert mobile app

## Android build environments

Builds use one explicit configuration: `development`, `integration`, or
`production`. The supported entry point is the PowerShell build script:

```powershell
cd mobile
.\tool\build-android.ps1 -Environment development
```

It validates the selected configuration before building, supplies its values as
Dart compile-time definitions, and writes a labelled artifact under
`build\releases\`. The resulting APK contains only the selected API base URL,
Mapbox token, and environment label; it does not choose an environment at app
launch.

| Environment | Configuration file | Intended use |
| --- | --- | --- |
| `development` | `config\development.json` | Local development, Android ID `com.rescue.alert` |
| `integration` | `config\integration.json` | Shared testing, Android ID `com.rescue.alert.integration` |
| `production` | `config\production.json` | Future release, Android ID `com.rescue.alert.production` |

Configuration files with tokens are local. Before the other builds are
available, copy their `.example` file, supply the real HTTPS endpoint and
Mapbox token, and keep the resulting JSON local:

```powershell
Copy-Item config\integration.json.example config\integration.json
Copy-Item config\production.json.example config\production.json
```

For a physical development device, give the script your PC's LAN or Tailscale
address. Do not use the emulator-only `10.0.2.2` address:

```powershell
.\tool\build-android.ps1 -Environment development -ApiBaseUrl http://100.x.y.z:8004
```

The backend and LiveKit configuration must separately advertise reachable LAN
or Tailscale addresses to the phones. Selecting the APK environment does not
make a desktop-local LiveKit server reachable by itself.

For interactive emulator work without the script, `.env.local` remains
supported by `flutter run`.

Production is a placeholder until its Firebase registration, signing key and
endpoint are configured; its Android build will fail until then.

Each Android flavor needs its own Firebase registration and corresponding
`google-services.json` in `android/app/src/<flavor>/` when its package ID
differs from the base config. Integration is registered in the same Firebase
project as its backend, so its push notification tokens match the server.

For a Play bundle, configure the integration upload keystore in the ignored
`android/key.properties`, then run:

```powershell
.\tool\build-android.ps1 -Environment integration -Mode release -Format appbundle
```

Release signing is separate for each environment: development and production
require `android/development-key.properties` and `android/production-key.properties`
respectively. Keep keystores and passwords private and backed up. The current
integration key is an upload key for the integration app only; do not use it
to replace a pre-existing Play upload key. Play Console must determine the
next available version code before uploading a bundle.

The Android variants currently share the `rescue` and `rescuealert` deep-link
schemes. When several are installed, Android may ask which app should open a
link; environment-specific links need to be designed alongside backend email
and notification links before relying on them across all environments.
