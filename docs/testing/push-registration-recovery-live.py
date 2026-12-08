"""Local-only Android push-registration recovery test; never prints tokens or env.

Uses a loopback proxy and a disposable debug build, then restores the exact
environment bytes, normal APK, reverse mapping, and proxy in a finally block.
"""
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
MOBILE = ROOT / 'mobile'
ENV_FILE = MOBILE / '.env.local'
APK = MOBILE / 'build/app/outputs/flutter-apk/app-debug.apk'
ADB = Path(os.environ['LOCALAPPDATA']) / 'Android/Sdk/platform-tools/adb.exe'
SERIAL = 'emulator-5554'
PORT = 18067
ACCOUNT = 'qa_ptt_access_20261126@example.test'

PROXY = r"""
import http from 'node:http';
import fs from 'node:fs';
const port = Number(process.env.QA_PUSH_PORT);
const gate = process.env.QA_PUSH_GATE;
http.createServer((req, res) => {
  const registration = req.method === 'POST' && req.url === '/api/notifications/token';
  if (registration && fs.existsSync(gate)) {
    req.resume(); res.writeHead(503, {'content-type':'application/json'});
    res.end('{"detail":"local test outage"}'); console.log('BLOCKED'); return;
  }
  const upstream = http.request({hostname:'127.0.0.1',port:8004,method:req.method,
    path:req.url,headers:{...req.headers,host:'localhost:8004'}}, (reply) => {
      if (registration) console.log('FORWARDED ' + reply.statusCode);
      res.writeHead(reply.statusCode,reply.headers); reply.pipe(res);
    });
  upstream.on('error', () => {if (!res.headersSent) res.writeHead(502); res.end();});
  req.pipe(upstream);
}).listen(port,'127.0.0.1',() => console.log('READY'));
"""


def run(args, *, cwd=ROOT, timeout=180):
    return subprocess.run([str(x) for x in args], cwd=cwd, check=True,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=timeout)


def database_timestamp():
    expression = (
        "from django.contrib.auth.models import User; "
        "from alerts.models import DeviceRegistration; "
        f"u=User.objects.get(username='{ACCOUNT}'); "
        "d=DeviceRegistration.objects.filter(user_uid=str(u.pk)).order_by('-last_seen').first(); "
        "print('QA_TIMESTAMP='+d.last_seen.isoformat() if d else 'QA_TIMESTAMP=NONE')"
    )
    output = run(['docker', 'compose', '-f', 'docker-compose.local.yml', 'exec', '-T',
                  'backend', 'python', 'manage.py', 'shell', '-c', expression]).stdout.decode()
    return output.split('QA_TIMESTAMP=', 1)[1].strip()


def wait_log(log, marker, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if marker in log.read_text(encoding='utf-8', errors='replace'):
            return
        time.sleep(1)
    raise RuntimeError(f'Timed out waiting for proxy marker {marker}.')


def main():
    original_env = ENV_FILE.read_bytes()
    match = re.findall(rb'(?m)^API_BASE_URL=[^\r\n]*', original_env)
    if len(match) != 1:
        raise RuntimeError('Expected exactly one API_BASE_URL entry in local env.')
    modified_env = re.sub(rb'(?m)^API_BASE_URL=[^\r\n]*',
                          f'API_BASE_URL=http://127.0.0.1:{PORT}'.encode(), original_env)
    reverse_list = run([ADB, '-s', SERIAL, 'reverse', '--list']).stdout.decode()
    if f'tcp:{PORT}' in reverse_list:
        raise RuntimeError('The chosen emulator reverse port is already in use.')
    with socket.socket() as probe:
        if probe.connect_ex(('127.0.0.1', PORT)) == 0:
            raise RuntimeError('The chosen local proxy port is already in use.')
    baseline = database_timestamp()
    if baseline == 'NONE':
        raise RuntimeError('The existing local QA account has no registered device.')
    print('Confirmed the local QA account already has a device registration.', flush=True)
    run(['cmd.exe', '/d', '/c', 'C:\\src\\flutter\\bin\\flutter.bat', 'build',
         'apk', '--debug', '--no-pub', '--dart-define=ENV=local'], cwd=MOBILE, timeout=300)
    print('Built the current normal APK to restore after testing.', flush=True)
    temporary = tempfile.TemporaryDirectory(prefix='rescue-push-test-')
    folder = Path(temporary.name)
    saved_apk = folder / 'original.apk'
    shutil.copyfile(APK, saved_apk)
    script = folder / 'proxy.mjs'
    script.write_text(PROXY, encoding='utf-8')
    gate = folder / 'outage'
    gate.write_text('block', encoding='utf-8')
    log_path = folder / 'proxy.log'
    proxy = None
    reverse_added = False
    env_restored = False
    try:
        ENV_FILE.write_bytes(modified_env)
        try:
            run(['cmd.exe', '/d', '/c', 'C:\\src\\flutter\\bin\\flutter.bat', 'build',
                 'apk', '--debug', '--no-pub', '--dart-define=ENV=local'], cwd=MOBILE, timeout=300)
        finally:
            ENV_FILE.write_bytes(original_env)
            env_restored = True
        print('Built fault-proxy APK and restored local env bytes.', flush=True)
        log = log_path.open('w', encoding='utf-8')
        proxy_env = os.environ.copy()
        proxy_env.update(QA_PUSH_PORT=str(PORT), QA_PUSH_GATE=str(gate))
        proxy = subprocess.Popen(['node', str(script)], env=proxy_env, stdout=log,
                                 stderr=log, creationflags=subprocess.CREATE_NO_WINDOW)
        wait_log(log_path, 'READY', 20)
        run([ADB, '-s', SERIAL, 'reverse', f'tcp:{PORT}', f'tcp:{PORT}'])
        reverse_added = True
        run([ADB, '-s', SERIAL, 'install', '-r', APK], timeout=90)
        run([ADB, '-s', SERIAL, 'shell', 'am', 'start', '-n', 'com.rescue.alert/.MainActivity'])
        wait_log(log_path, 'BLOCKED', 90)
        print('Observed a real Android registration attempt receive the injected 503.', flush=True)
        if database_timestamp() != baseline:
            raise RuntimeError('Registration timestamp changed while all requests were blocked.')
        print('Confirmed the backend registration was unchanged during the outage.', flush=True)
        gate.unlink()
        wait_log(log_path, 'FORWARDED 204', 90)
        print('Observed a retry receive HTTP 204 after the service recovered.', flush=True)
        if database_timestamp() == baseline:
            raise RuntimeError('The backend registration timestamp did not update.')
        print('Confirmed the backend saved the recovered registration.', flush=True)
    finally:
        errors = []
        def cleanup(action):
            try:
                action()
            except Exception as error:
                errors.append(str(error))
        if not env_restored:
            cleanup(lambda: ENV_FILE.write_bytes(original_env))
        if ENV_FILE.read_bytes() != original_env:
            errors.append('Local env restoration check failed.')
        if reverse_added:
            cleanup(lambda: run([ADB, '-s', SERIAL, 'reverse', '--remove', f'tcp:{PORT}']))
        if proxy is not None:
            cleanup(proxy.terminate)
            cleanup(lambda: proxy.wait(timeout=10))
            cleanup(log.close)
        cleanup(lambda: shutil.copyfile(saved_apk, APK))
        cleanup(lambda: run([ADB, '-s', SERIAL, 'install', '-r', APK], timeout=90))
        cleanup(lambda: run([ADB, '-s', SERIAL, 'shell', 'am', 'start', '-n', 'com.rescue.alert/.MainActivity']))
        cleanup(temporary.cleanup)
        if errors:
            raise RuntimeError('Cleanup failed: ' + '; '.join(errors))
        print('Restored exact env, original normal APK, reverse mapping and proxy.', flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(f'Local recovery test failed: {error}', file=sys.stderr)
        sys.exit(1)
