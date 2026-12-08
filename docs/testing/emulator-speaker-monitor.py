"""Capture synthetic-tone PTT output around PRESS/RELEASE/STOP stdin markers."""
import math
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path

import grpc
from emulator_controller_pb2 import AudioFormat
from emulator_controller_pb2_grpc import EmulatorControllerStub


def endpoint(adb, serial):
    raw = subprocess.check_output([adb, '-s', serial, 'emu', 'avd', 'discoverypath'], text=True)
    path = Path(raw.splitlines()[0].strip())
    entries = dict(line.split('=', 1) for line in path.read_text().splitlines() if '=' in line)
    channel = grpc.insecure_channel('127.0.0.1:' + entries['grpc.port'])
    token = entries.get('grpc.token', '')
    return EmulatorControllerStub(channel), [('authorization', 'Bearer ' + token)] if token else None


def main():
    adb, receiver = sys.argv[1:3]
    stub, auth = endpoint(adb, receiver)
    fmt = AudioFormat(samplingRate=48000, channels=AudioFormat.Mono, format=AudioFormat.AUD_FMT_S16)
    stream = stub.streamAudio(fmt, metadata=auth, timeout=40)
    chunks = []
    errors = []

    def capture():
        try:
            for packet in stream:
                chunks.append((time.monotonic(), packet.audio))
        except grpc.RpcError as error:
            if error.code() != grpc.StatusCode.CANCELLED:
                errors.append(error.code().name)

    thread = threading.Thread(target=capture, daemon=True)
    thread.start()
    markers = {}
    print('READY', flush=True)
    for line in sys.stdin:
        marker = line.strip()
        markers[marker] = time.monotonic()
        if marker == 'STOP':
            break
    stream.cancel()
    thread.join(timeout=3)
    if errors or not {'PRESS', 'RELEASE', 'STOP'} <= markers.keys():
        raise RuntimeError(f'Audio capture incomplete: {errors}')
    size = 4800
    basis = [(math.cos(2 * math.pi * 700 * n / 48000),
              math.sin(2 * math.pi * 700 * n / 48000)) for n in range(size)]

    def tone(start, end):
        data = b''.join(chunk for when, chunk in chunks if start <= when < end)
        count = len(data) // 2
        if count < size:
            raise RuntimeError('Insufficient received audio samples')
        samples = struct.unpack(f'<{count}h', data[:count * 2])
        peak = 0.0
        for offset in range(0, count - size + 1, size):
            window = samples[offset:offset + size]
            real = sum(value * pair[0] for value, pair in zip(window, basis))
            imag = sum(value * pair[1] for value, pair in zip(window, basis))
            peak = max(peak, 2 * math.hypot(real, imag) / size)
        return peak

    during = tone(markers['PRESS'] + 1, markers['RELEASE'] - 0.5)
    after = tone(markers['RELEASE'] + 1.5, markers['STOP'])
    print(f'700 Hz during press={during:.1f}, after release={after:.3f}', flush=True)
    if during < 150 or after > max(150, during * 0.15):
        raise RuntimeError('Expected tone or post-release mute was not observed')


if __name__ == '__main__':
    main()
