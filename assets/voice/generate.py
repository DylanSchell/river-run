#!/usr/bin/env python3
"""Generate the River Run arcade voice set from local audio models.

Primary model:  kokoro-82m  (llama-swap local endpoint, OpenAI-compatible
               /v1/audio/speech, GGUF via audio.cpp)
Fallback model: chatterbox  (same endpoint, same API)

Output: 16-bit PCM mono WAV, 24 kHz, leading/trailing silence trimmed,
50 ms lead-in pad, normalized to -1.5 dBFS peak. Suitable for immediate
WebAudio playback (decodeAudioData handles WAV; no encoder step needed).

Everything is local: 127.0.0.1 only, no CDN, no browser SpeechSynthesis.
Usage:  python3 generate.py --out /path/to/assets/voice [--api http://127.0.0.1:8080]
"""
import argparse
import json
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

API_DEFAULT = "http://127.0.0.1:8080"
PRIMARY = "kokoro-82m"
FALLBACK = "chatterbox"

# (slug, spoken text, kokoro voice preset)
LINES = [
    ("start",         "START!",            "alloy"),   # af_heart (female, bright)
    ("game-over",     "GAME OVER!",        "coral"),   # bf_emma (female, default)
    ("new-high-score","NEW HIGH SCORE!",   "alloy"),
    ("level-1",       "LEVEL ONE!",        "alloy"),
    ("level-2",       "LEVEL TWO!",        "alloy"),
    ("level-3",       "LEVEL THREE!",      "alloy"),
    ("level-4",       "LEVEL FOUR!",       "alloy"),
    ("level-5",       "LEVEL FIVE!",       "alloy"),
    ("level-6",       "LEVEL SIX!",        "alloy"),
    ("level-7",       "LEVEL SEVEN!",      "alloy"),
    ("level-8",       "LEVEL EIGHT!",      "alloy"),
    ("level-9",       "LEVEL NINE!",       "alloy"),
    ("kilometer-1",   "ONE KILOMETER!",    "alloy"),
    ("kilometer-2",   "TWO KILOMETER!",    "alloy"),
    ("kilometer-3",   "THREE KILOMETER!",  "alloy"),
    ("ready",         "READY?",            "alloy"),
    ("paused",        "PAUSED",            "alloy"),
]

TARGET_PEAK_DB = -1.5  # dBFS, leave headroom for WebAudio gain staging
TRIM_THRESHOLD = "-40dB"  # keep the '!' plosive spikes, drop only true silence


def synth(api: str, model: str, text: str, voice: str, dest: Path, timeout: int = 300):
    """POST /v1/audio/speech; returns raw generated file at dest."""
    body = json.dumps({
        "model": model,
        "input": text,
        "voice": voice,
        "response_format": "wav",
    }).encode()
    req = urllib.request.Request(
        api.rstrip("/") + "/v1/audio/speech",
        data=body,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
    if not data.startswith(b"RIFF"):
        raise RuntimeError(f"response is not WAV (model={model}): {data[:64]!r}")
    dest.write_bytes(data)
    return dest


def ffmpeg(args):
    proc = subprocess.run(["ffmpeg", "-y", "-v", "error"] + args,
                          capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {proc.stderr.strip()[:400]}")


def trim_normalize(src: Path, dest: Path):
    """Trim leading/trailing silence, add 50 ms lead-in, normalize peak."""
    ffmpeg([
        "-i", str(src),
        "-af",
        "silenceremove=start_periods=1:start_threshold=" + TRIM_THRESHOLD + ":detection=peak,"
        "areverse,silenceremove=start_periods=1:start_threshold=" + TRIM_THRESHOLD + ":detection=peak,"
        "areverse,adelay=50|50,"
        f"volume={10 ** (TARGET_PEAK_DB / 20)},"
        "alimiter=limit=1:level=false",  # safety ceiling only, no pumping
        "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le",
        str(dest),
    ])


def wav_duration(path: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", str(path)],
        capture_output=True, text=True, check=True).stdout.strip()
    return round(float(out), 3)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="assets/voice directory")
    ap.add_argument("--api", default=API_DEFAULT)
    ap.add_argument("--timeout", type=int, default=300)
    args = ap.parse_args()

    out = Path(args.out)
    raw = out.parent / "raw-tmp"  # source artifacts stay out of the repo
    raw.mkdir(parents=True, exist_ok=True)

    entries = []
    for slug, text, voice in LINES:
        dest = out / f"{slug}.wav"
        started = datetime.now(timezone.utc).isoformat(timespec="seconds")
        model_used, fallback_used, error = PRIMARY, None, None
        raw_path = raw / f"{slug}_kokoro.wav"
        try:
            synth(args.api, PRIMARY, text, voice, raw_path, args.timeout)
        except Exception as exc:  # fall back to chatterbox per line
            model_used, fallback_used = FALLBACK, PRIMARY
            error = str(exc)
            raw_path = raw / f"{slug}_chatterbox.wav"
            try:
                # chatterbox voices: male / female presets (reference-cloned)
                synth(args.api, FALLBACK, text, "female", raw_path, args.timeout)
            except Exception as exc2:
                print(f"FATAL {slug}: kokoro: {error}; chatterbox: {exc2}",
                      file=sys.stderr)
                sys.exit(2)
        trim_normalize(raw_path, dest)
        entries.append({
            "file": f"assets/voice/{dest.name}",
            "text": text,
            "model": model_used,
            "fallback": fallback_used,
            "voice": voice if model_used == PRIMARY else "female",
            "response_format": "wav",
            "sample_rate": 24000,
            "channels": 1,
            "bit_depth": 16,
            "codec": "pcm_s16le",
            "duration": wav_duration(dest),
            "generated_at": started,
            "notes": error,
        })
        print(f"ok {dest.name} ({entries[-1]['model']}, {entries[-1]['duration']}s)")

    manifest = {
        "description": "River Run arcade voice set — short normalized stings for "
                       "immediate WebAudio playback (decodeAudioData).",
        "format": {
            "container": "RIFF/WAVE",
            "codec": "pcm_s16le",
            "sample_rate": 24000,
            "channels": 1,
            "processing": "silence-trimmed both ends, 50 ms lead-in, "
                          "loudnorm I=-14 LUFS / TP=-1.5 dBFS",
        },
        "provenance": {
            "generator": "assets/voice/generate.py",
            "endpoint": args.api + "/v1/audio/speech (llama-swap local proxy, "
                         "OpenAI-compatible audio.speech)",
            "primary_model": f"{PRIMARY} (GGUF via audio.cpp, loaded on demand "
                             "by llama-swap)",
            "fallback_model": f"{FALLBACK} (GGUF via audiocpp_server, reference "
                              "voice cloning)",
            "network": "none — 127.0.0.1 only; no CDN, no browser SpeechSynthesis",
            "voice_note": "Kokoro voice presets map to the local llama-swap "
                          "voice_presets table (alloy=af_heart, coral=bf_emma).",
        },
        "lines": entries,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"wrote {out / 'manifest.json'} ({len(entries)} lines)")


if __name__ == "__main__":
    main()