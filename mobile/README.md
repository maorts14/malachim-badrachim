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
| `development` | `config\development.json` | Local emulator or a PC reachable from a physical test device |
| `integration` | `config\integration.json` | Shared pre-production environment |
| `production` | `config\production.json` | Released application |

Only the development configuration is committed. Before the other builds are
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
