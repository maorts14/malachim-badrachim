"""Local QA only: inject a synthetic tone and measure another emulator's output.

Requires grpcio, generated emulator_controller_pb2 modules in PYTHONPATH, two
already-connected QA devices, and the talk control bounds supplied as args.
The discovery files contain credentials; this script never prints them.
"""
import argparse
import math
import struct
import subprocess
import threading
import time
from pathlib import Path

import grpc
from emulator_controller_pb2 import AudioFormat, AudioPacket
from emulator_controller_pb2_grpc import EmulatorControllerStub


def endpoint(adb, serial):
    raw = subprocess.check_output([adb, '-s', serial, 'emu', 'avd', 'discoverypath'], text=True)
    path = Path(raw.splitlines()[0].strip())
    entries = dict(line.split('=', 1) for line in path.read_text().splitlines() if '=' in line)
    channel = grpc.insecure_channel('127.0.0.1:' + entries['grpc.port'])
    token = entries.get('grpc.token', '')
    metadata = [('authorization', 'Bearer ' + token)] if token else None
    return EmulatorControllerStub(channel), metadata


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--adb', required=True)
    parser.add_argument('--sender', default='emulator-5554')
    parser.add_argument('--receiver', default='emulator-5556')
    parser.add_argument('--x', type=int, required=True)
    parser.add_argument('--y', type=int, required=True)
    parser.add_argument('--verify-release', action='store_true')
    args = parser.parse_args()
    sender, sender_auth = endpoint(args.adb, args.sender)
    receiver, receiver_auth = endpoint(args.adb, args.receiver)
    fmt = AudioFormat(samplingRate=48000, channels=AudioFormat.Mono, format=AudioFormat.AUD_FMT_S16)
    input_fmt = AudioFormat(samplingRate=48000, channels=AudioFormat.Mono, format=AudioFormat.AUD_FMT_S16,
                            mode=AudioFormat.MODE_REAL_TIME)
    captured = bytearray()
    chunks = []
    stream = receiver.streamAudio(fmt, metadata=receiver_auth, timeout=22)
    errors = []

    def capture():
        try:
            for packet in stream:
                captured.extend(packet.audio)
                chunks.append((time.monotonic(), packet.audio))
        except grpc.RpcError as error:
            if error.code() != grpc.StatusCode.CANCELLED:
                errors.append(error.code().name)

    thread = threading.Thread(target=capture, daemon=True)
    thread.start()
    time.sleep(1)
    pressed_at = time.monotonic()
    press = subprocess.Popen([args.adb, '-s', args.sender, 'shell', 'input', 'swipe',
                              str(args.x), str(args.y), str(args.x), str(args.y),
                              '6500' if args.verify_release else '12000'])
    released_at = []
    def wait_for_release():
        press.wait()
        released_at.append(time.monotonic())
    threading.Thread(target=wait_for_release, daemon=True).start()
    last_injected_at = []

    def packets():
        # Allow PTT negotiation before generating a synthetic, modulated tone.
        time.sleep(2)
        for index in range(500 if args.verify_release else 400):
            samples = [int(12000 * (0.6 + 0.4 * math.sin(2 * math.pi * 3 * (index * 960 + n) / 48000)) *
                           math.sin(2 * math.pi * 700 * (index * 960 + n) / 48000)) for n in range(960)]
            last_injected_at[:] = [time.monotonic()]
            yield AudioPacket(format=input_fmt, audio=struct.pack('<960h', *samples))
            time.sleep(0.02)

    try:
        sender.injectAudio(packets(), metadata=sender_auth, timeout=18)
        press.wait(timeout=15)
        time.sleep(1)
    finally:
        if press.poll() is None:
            press.terminate()
        stream.cancel()
        thread.join(timeout=3)
    if errors:
        raise RuntimeError(f'Audio capture failed: {errors}')
    count = len(captured) // 2
    if count == 0:
        raise RuntimeError('No speaker samples captured')
    samples = struct.unpack(f'<{count}h', captured[:count * 2])
    rms = math.sqrt(sum(sample * sample for sample in samples) / count)
    peak = max(abs(sample) for sample in samples)
    print(f'Received {count} speaker samples; RMS={rms:.1f}, peak={peak}.')
    if rms < 30 or peak < 300:
        raise RuntimeError('Speaker capture was silent or near-silent')
    window_size = 4800
    basis = {
        frequency: [(math.cos(2 * math.pi * frequency * n / 48000),
                     math.sin(2 * math.pi * frequency * n / 48000))
                    for n in range(window_size)]
        for frequency in (600, 700, 800)
    }
    strongest = (0.0, 0.0)
    for start in range(0, count - window_size, window_size):
        window = samples[start:start + window_size]
        amplitudes = []
        for frequency in (600, 700, 800):
            real = sum(value * pair[0] for value, pair in zip(window, basis[frequency]))
            imag = sum(value * pair[1] for value, pair in zip(window, basis[frequency]))
            amplitudes.append(2 * math.hypot(real, imag) / window_size)
        if amplitudes[1] > strongest[0]:
            strongest = (amplitudes[1], max(amplitudes[0], amplitudes[2]))
    print(f'Strongest 700 Hz window amplitude={strongest[0]:.1f}; adjacent bands={strongest[1]:.1f}.')
    if strongest[0] < 150 or strongest[0] < strongest[1] * 1.5:
        raise RuntimeError('Expected synthetic tone was not identified in the received audio')
    if args.verify_release:
        if not released_at or not last_injected_at or last_injected_at[0] < released_at[0] + 3:
            raise RuntimeError('Synthetic audio was not injected long enough after release')

        def tone_level(start, end):
            audio = b''.join(data for when, data in chunks if start <= when < end)
            sample_count = len(audio) // 2
            if sample_count < window_size:
                return None
            values = struct.unpack(f'<{sample_count}h', audio[:sample_count * 2])
            result = 0.0
            for offset in range(0, sample_count - window_size + 1, window_size):
                window = values[offset:offset + window_size]
                real = sum(value * pair[0] for value, pair in zip(window, basis[700]))
                imag = sum(value * pair[1] for value, pair in zip(window, basis[700]))
                result = max(result, 2 * math.hypot(real, imag) / window_size)
            return result

        during = tone_level(pressed_at + 2.5, released_at[0] - 0.5)
        after = tone_level(released_at[0] + 1.5, last_injected_at[0] - 0.5)
        print(f'700 Hz amplitude during press={during}, after release={after}.')
        if during is None or after is None:
            raise RuntimeError('Insufficient speaker capture to assess mute after release')
        if during < 150 or after > max(150, during * 0.15):
            raise RuntimeError('Expected tone continued after releasing push-to-talk')


if __name__ == '__main__':
    main()
