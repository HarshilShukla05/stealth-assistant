"""Keep one speech model hot and transcribe explicitly selected interview audio."""

import argparse
import hmac
import io
import json
import logging
import os
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np


def read_pcm(wav_bytes):
    with wave.open(io.BytesIO(wav_bytes), "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, 16000):
            raise ValueError("Unsupported WAV format.")
        frames = audio.getnframes()
        pcm = audio.readframes(frames)
        if not frames or len(pcm) != frames * 2:
            raise ValueError("The WAV audio is empty or truncated.")
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0


def make_transcriber(engine, device, name, language):
    threads = max(1, min(6, (os.cpu_count() or 2) // 2))
    if engine == "onnx":
        from sherpa_onnx import OfflineRecognizer

        if not name:
            raise ValueError("Point --model at an extracted Sherpa ONNX Whisper directory.")
        path = Path(name)
        encoder = next(path.glob("*-encoder.int8.onnx"), None)
        decoder = next(path.glob("*-decoder.int8.onnx"), None)
        tokens = next(path.glob("*-tokens.txt"), None)
        if not encoder or not decoder or not tokens:
            raise ValueError("The model directory needs the int8 encoder, int8 decoder, and tokens file.")
        selected = "cpu" if device == "auto" else device
        model = OfflineRecognizer.from_whisper(
            encoder=str(encoder),
            decoder=str(decoder),
            tokens=str(tokens),
            language=language or ("en" if ".en-" in encoder.name else ""),
            num_threads=threads,
            provider=selected,
        )

        def decode(samples):
            stream = model.create_stream()
            stream.accept_waveform(16000, samples)
            model.decode_stream(stream)
            return stream.result.text.strip()

        return decode, selected, path.name

    import ctranslate2
    from faster_whisper import WhisperModel

    selected = device
    if device == "auto":
        selected = "cuda" if ctranslate2.get_cuda_device_count() else "cpu"
    name = name or ("large-v3-turbo" if selected == "cuda" else "base")
    model = WhisperModel(
        name,
        device=selected,
        compute_type="int8_float16" if selected == "cuda" else "int8",
        cpu_threads=threads,
        num_workers=2 if selected == "cuda" else 1,
    )

    def decode(samples):
        # Cuepoint already supplies 16 kHz PCM. Array input keeps faster-whisper
        # out of its file decoder, which is incompatible with PyAV 19 in 1.2.1.
        segments, _ = model.transcribe(
            samples,
            language=language,
            beam_size=1,
            condition_on_previous_text=False,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 300, "speech_pad_ms": 180},
        )
        return " ".join(segment.text.strip() for segment in segments if segment.text.strip())

    return decode, selected, Path(name).name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=4311)
    parser.add_argument("--engine", default="faster-whisper", choices=["faster-whisper", "onnx"])
    parser.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda"])
    parser.add_argument("--model", default=os.environ.get("WHISPER_MODEL"))
    parser.add_argument("--language", help="Fix an ISO language code such as en or ko for faster decoding.")
    args = parser.parse_args()

    token = os.environ.get("TRANSCRIPTION_TOKEN", "")
    if args.host not in {"127.0.0.1", "localhost", "::1"} and not token:
        parser.error("Set TRANSCRIPTION_TOKEN when listening beyond localhost.")
    decode, device, name = make_transcriber(args.engine, args.device, args.model, args.language)
    slots = threading.BoundedSemaphore(2 if device == "cuda" and args.engine == "faster-whisper" else 1)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def authorized(self):
            provided = self.headers.get("Authorization", "").encode("utf-8")
            if not token or hmac.compare_digest(provided, ("Bearer " + token).encode("utf-8")):
                return True
            self.send_json(401, {"error": "Transcription worker authorization failed."})
            return False

        def send_json(self, code, data):
            result = json.dumps(data).encode("utf-8")
            try:
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(result)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(result)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self):
            if not self.authorized():
                return
            if self.path == "/health":
                self.send_json(200, {"ready": True, "device": device, "model": os.path.basename(name)})
            else:
                self.send_json(404, {"error": "Unknown worker route."})

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != "/transcribe":
                self.send_json(404, {"error": "Unknown worker route."})
                return
            length = self.headers.get("Content-Length", "")
            if not length.isdecimal() or not 44 < int(length) <= 600_000:
                self.send_json(400, {"error": "Send 16-bit mono WAV audio, up to 18 seconds."})
                return
            self.connection.settimeout(8)
            try:
                samples = read_pcm(self.rfile.read(int(length)))
            except (ValueError, OSError, EOFError, wave.Error):
                self.send_json(400, {"error": "Audio must be a 16 kHz, 16-bit mono WAV."})
                return
            if not slots.acquire(timeout=15):
                self.send_json(503, {"error": "The speech worker is busy."})
                return
            started = time.monotonic()
            try:
                text = decode(samples)
                self.send_json(200, {"text": text, "latencyMs": round((time.monotonic() - started) * 1000)})
            except Exception:
                logging.exception("Transcription failed (%s, %s)", args.engine, device)
                self.send_json(500, {"error": "The speech model could not decode this audio. Check the speech worker terminal for details."})
            finally:
                slots.release()

    with ThreadingHTTPServer((args.host, args.port), Handler) as server:
        print(f"Cuepoint transcription ready on {args.host}:{args.port} ({device}, {name})", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
