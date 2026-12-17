#!/usr/bin/env python3
"""CLI Linux de whisperx_transcriber (equivalente agéntico a run.ps1).

Envuelve el binario `whisperx` del sandbox de uv y emite un envelope JSON con
el texto + palabras (segmentos). Degradación graciosa: si el motor no está
instalado o falla a mitad de camino, el CLI igual responde con un envelope
estructurado y mensajes accionables.

No importa ninguna dependencia de whisperx en tiempo de import: todo es stdlib
hasta que se invoca main(). Así --help y las fallas tempranas funcionan aunque
el motor todavía no esté instalado.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys

TOOL_NAME = "whisperx-transcriber"

SUPPORTED_MODELS = ["tiny", "base", "small", "medium", "large-v1", "large-v2", "large-v3", "large-v3-turbo", "turbo"]

WHISPERX_INSTALL_HINT = (
    'Instalalo con: uv tool install whisperx --torch-backend cpu '
    '--with "torch==2.5.1" --with "torchaudio==2.5.1" --with "setuptools<81" '
    '--with "speechbrain<1.1" --with "pytorch-lightning==2.1.4" --with "lightning==2.1.4" --with "requests" '
    '(o corre install.sh / uv tool install . en la carpeta de la tool).'
)


def _fail(msg: str, code: int = 2) -> int:
    print(json.dumps({"tool": TOOL_NAME, "status": "error", "error": msg}, ensure_ascii=False, indent=2))
    return code


def _find_whisperx_bin() -> str:
    """Resuelve el ejecutable whisperx: WHISPERX_BIN > bin del mismo venv > PATH."""
    env = os.environ.get("WHISPERX_BIN")
    if env and os.path.isfile(env):
        return env
    for cand in (os.path.join(sys.prefix, "bin", "whisperx"), os.path.join(sys.exec_prefix, "bin", "whisperx")):
        if os.path.isfile(cand):
            return cand
    return shutil.which("whisperx") or shutil.which("whisperx.exe") or ""


def _resolve_whisperx() -> str:
    """Devuelve: ruta al binario whisperx, 'module' (importable en el venv) o ''."""
    binpath = _find_whisperx_bin()
    if binpath:
        return binpath
    site = os.path.join(sys.prefix, "lib", "python%d.%d" % sys.version_info[:2], "site-packages", "whisperx")
    if os.path.isdir(site):
        return "module"
    return ""


def _build_base_cmd() -> list[str]:
    """Comando base para lanzar whisperx (binario del venv/PATH o -m whisperx)."""
    resolved = _resolve_whisperx()
    if resolved == "module":
        return [sys.executable, "-m", "whisperx"]
    return [resolved]


def _is_ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


def _cache_env(cache_dir: str) -> dict[str, str]:
    env = dict(os.environ)
    env["HF_HOME"] = os.path.join(cache_dir, "huggingface")
    env["TORCH_HOME"] = os.path.join(cache_dir, "torch")
    return env


def _resolve_output_dir(audio: str, output: str) -> str:
    if output:
        out = output
    else:
        out = os.path.dirname(os.path.abspath(audio)) or "."
    os.makedirs(out, exist_ok=True)
    return out


def _read_json_result(output_dir: str, audio: str) -> dict:
    """Lee el <basename>.json que escribe whisperx (--output_format json)."""
    base = os.path.splitext(os.path.basename(audio))[0]
    path = os.path.join(output_dir, base + ".json")
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except (OSError, json.JSONDecodeError):
            return {}
    return {}


def _envelope(args, result: dict, warnings: list[str]) -> dict:
    segments = result.get("segments") or []
    text = "\n".join((s.get("text") or "").strip() for s in segments if (s.get("text") or "").strip())
    words = [w for s in segments for w in (s.get("words") or [])]
    if args.diarize and segments and not all("speaker" in s for s in segments):
        warnings.append("La diarizacion no asigno etiquetas de orador (verificar --hf-token y el acceso a los modelos gated de pyannote).")
    diarize_ok = bool(segments) and all("speaker" in s for s in segments) if args.diarize else None

    return {
        "tool": TOOL_NAME,
        "status": "ok",
        "metadata": {
            "audio": os.path.abspath(args.audio),
            "language": args.language,
            "model": args.model,
            "compute_type": args.compute_type,
            "vad_method": args.vad_method,
            "diarize": bool(args.diarize),
            "diarize_ok": diarize_ok,
            "aligned": not args.no_align,
            "output_dir": os.path.abspath(args.output),
        },
        "segments": segments,
        "words": words,
        "transcript": text,
        "warnings": warnings,
    }


def _run_smoke(args) -> int:
    """Smoke test portable: ffmpeg -version + import faster_whisper + transcripcion del tono con tiny."""
    problems = []
    if not _is_ffmpeg_available():
        problems.append("ffmpeg no esta en PATH (whisperx lo necesita para decodificar audio).")
    try:
        import faster_whisper  # noqa: F401
    except Exception as e:  # (solo relevante en este env)
        problems.append(f"faster_whisper no importable: {e}")
    try:
        import whisperx  # noqa: F401
    except Exception as e:
        problems.append(f"whisperx no importable: {e}")

    if problems:
        return _fail("Smoke test fallo en prerrequisitos: " + " ".join(problems), 1)

    import tempfile

    tmp = tempfile.mkdtemp(prefix="whisperx_smoke_")
    wav = os.path.join(tmp, "smoketest.wav")
    # Tono sintetico (equivalent of System.Speech en Windows): sweep 220->440Hz con envolvente
    # de 3s. No habla real, pero valida pipeline VAD+ASR+writer+JSON de principio a fin.
    tone = subprocess.run([
        "ffmpeg", "-y", "-f", "lavfi",
        "-i", "sine=frequency=220:duration=3",
        "-filter_complex", "[0:a]volume=enable='between(t,0.2,2.8)':volume=0.5,afade=t=out:st=2.6:d=0.4,asetrate=22050*0.5,aresample=48000[a]",
        "-map", "[a]", "-ar", "16000", "-ac", "1", wav,
    ], capture_output=True)
    if tone.returncode != 0:
        return _fail("Smoke test: no se pudo generar el tono con ffmpeg: " + (tone.stderr.decode(errors="replace")[-400:] or "rc!=0"), 1)

    cmd = _build_base_cmd() + [
        wav, "--model", "tiny", "--language", "es", "--compute_type", args.compute_type,
        "--output_dir", tmp, "--output_format", "json", "--vad_method", args.vad_method,
        "--no_align", "--verbose", "False",
    ]
    print(f"[Smoke] {cmd[0]} --model tiny ...", file=sys.stderr)
    env = _cache_env(args.cache)
    try:
        run = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=1800)
    except subprocess.TimeoutExpired:
        return _fail("Smoke test: whisperx no termino en 30min (descarga de modelos lenta). El instalador quedo correcto; reintenta luego.", 1)
    if run.stdout:
        sys.stdout.write(run.stdout, end="") if False else None
        print(run.stdout, file=sys.stderr)
    if run.stderr:
        print(run.stderr, file=sys.stderr)

    result = _read_json_result(tmp, wav)
    ok = run.returncode == 0 and bool(result)
    print(json.dumps({"tool": TOOL_NAME, "smoke": "ok" if ok else "fail",
                      "exit_code": run.returncode, "segments": len(result.get("segments") or [])}))
    shutil.rmtree(tmp, ignore_errors=True)
    if not args.keep_cache:
        shutil.rmtree(args.cache, ignore_errors=True)
    return 0 if ok else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog=TOOL_NAME,
        description="Transcripcion ASR local con WhisperX (VAD + transcripcion + alineacion fonetica + diarizacion opcional). Emite un envelope JSON con texto + palabras. Wrapper agil del binario whisperx del sandbox uv.",
    )
    parser.add_argument("--audio", "--audio-file", dest="audio", default="", help="Ruta al archivo de audio (.mp3, .wav, .opus, ...). (obligatorio cuando no se usa --smoke-test)")
    parser.add_argument("--language", default="es", help="Codigo de idioma (default: es)")
    parser.add_argument("--model", default="small", help="Tamano del modelo: " + "|".join(SUPPORTED_MODELS) + " (default: small)")
    parser.add_argument("--output", "--output-dir", dest="output", default="", help="Carpeta de salida (default: la del audio de origen)")
    parser.add_argument("--diarize", action="store_true", help="Activa diarizacion de oradores (requiere --hf-token)")
    parser.add_argument("--hf-token", default=os.environ.get("HF_TOKEN", ""), help="Token de HuggingFace para los modelos gated de pyannote")
    parser.add_argument("--compute-type", default="int8", help="compute_type: int8|float16|float32 (default: int8, CPU-safe)")
    parser.add_argument("--vad-method", default="silero", choices=["silero", "pyannote"], help="VAD (default: silero, mas liviano; pyannote = mas preciso pero pesado)")
    parser.add_argument("--threads", type=int, default=0, help="Hilos para torch/faster-whisper en CPU (0 = default del motor)")
    parser.add_argument("--no-align", action="store_true", help="Omitir la alineacion fonetica (mas rapido y liviano; sin timestamps por palabra en el JSON)")
    parser.add_argument("--keep-cache", action="store_true", help="No borrar la cache de modelos (HF_HOME/TORCH_HOME) al terminar")
    parser.add_argument("--cache", default=os.path.join(os.environ.get("XDG_CACHE_HOME", os.path.expanduser("~/.cache")), "whisperx_transcriber"), help="Directorio de cache de modelos")
    parser.add_argument("--smoke-test", action="store_true", help="Corre el smoke test de humo (tono sintetico via ffmpeg, modelo tiny) y sale")

    args = parser.parse_args(argv)
    args.cache = os.path.abspath(os.path.expanduser(args.cache))

    if args.smoke_test:
        return _run_smoke(args)

    if not args.audio:
        parser.print_help()
        return _fail("--audio es obligatorio (o --smoke-test). Corre --help para ver el uso completo.", 2)

    if not os.path.isfile(args.audio):
        return _fail(f"No existe el archivo de audio: {args.audio}", 2)

    if args.diarize and not args.hf_token:
        return _fail("--diarize requiere --hf-token (modelos gated de pyannote).", 2)

    if args.model not in SUPPORTED_MODELS:
        return _fail(f"Modelo no soportado: {args.model} (soportados: {', '.join(SUPPORTED_MODELS)})", 2)

    if not _is_ffmpeg_available():
        print("whisperx-transcriber: AVISO ffmpeg no esta en PATH; whisperx puede fallar al decodificar el audio.", file=sys.stderr)

    resolved = _resolve_whisperx()
    if not resolved:
        return _fail("No se encontro el motor whisperx en WHISPERX_BIN, el bin del venv actual ni PATH. " + WHISPERX_INSTALL_HINT, 1)

    audio = os.path.abspath(args.audio)
    output_dir = _resolve_output_dir(audio, args.output)
    cache_dir = args.cache
    os.makedirs(cache_dir, exist_ok=True)
    env = _cache_env(cache_dir)

    cmd = _build_base_cmd() + [
        audio, "--model", args.model, "--language", args.language,
        "--compute_type", args.compute_type, "--output_dir", output_dir,
        "--output_format", "json", "--vad_method", args.vad_method,
    ]
    if args.no_align:
        cmd.append("--no_align")
    if args.threads and args.threads > 0:
        cmd += ["--threads", str(args.threads)]
    if args.diarize:
        cmd += ["--diarize", "--hf_token", args.hf_token]

    print(f"Iniciando transcripcion agentica (modelo={args.model}, output={output_dir}, motor={cmd[0]})...", file=sys.stderr)
    try:
        run = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=21600)
    except subprocess.TimeoutExpired:
        return _fail("whisperx supero el timeout de 6h (descarga de modelos o transcripcion de audio muy largo). Cache quedó intacta.", 1)

    if run.stdout:
        print(run.stdout, file=sys.stderr)
    if run.stderr:
        print(run.stderr, file=sys.stderr)

    result = _read_json_result(output_dir, args.audio)
    warnings: list[str] = []
    if run.returncode != 0:
        warnings.append(f"whisperx termino con exit_code {run.returncode}. El envelope refleja el resultado parcial si hubo JSON generado.")

    envelope = _envelope(args, result, warnings)
    envelope["exit_code"] = run.returncode
    print(json.dumps(envelope, ensure_ascii=False, indent=2))

    if not args.keep_cache:
        shutil.rmtree(cache_dir, ignore_errors=True)

    return run.returncode


if __name__ == "__main__":
    raise SystemExit(main())