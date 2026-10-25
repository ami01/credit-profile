#!/usr/bin/env python3
"""Rebuild docs/credit-profile-tutorial.mp4. See README.md in this folder.

    python3 docs/tutorial/make.py                       # all steps, Samantha's voice
    python3 docs/tutorial/make.py record encode         # only these steps
    python3 docs/tutorial/make.py --voice daniel voice record music encode   # -> credit-profile-tutorial-daniel.mp4

Steps: run (the real CLI commands, needs network), voice (macOS `say`), shots (headless Chrome,
needs network), record (headless Chrome), music (music.py), encode (ffmpeg). Work files go to docs/tutorial/build/,
and those that depend on the voice's timing to build/<voice>/."""
import glob, json, os, re, shutil, subprocess, sys, wave

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
V = os.path.join(HERE, "build")
# macOS voice and words per minute; the first is the main video, the others get their name in the file name
VOICES = {"samantha": ("Samantha", 178), "daniel": ("Daniel", 172)}
PAUSE = 0.3                 # between sentences
LEAD, TAIL = 0.3, 0.6       # silence before and after each scene's narration
STEPS = ["run", "voice", "shots", "record", "music", "encode"]
MUSIC_LUFS = -24   # the voice is at -16; ducked a few dB more while it speaks
# what the CLI scenes show; the narration and highlights in record.js refer to this author's output
AUTHOR, OPENALEX_ID, LIMIT = "Jonathan A Eisen", "A5059066311", 80
# the full-text scene: an author with papers among the example texts (examples/fulltext/)
FT_ORCID, FT_FILE = "0000-0002-0468-5962", "quoc-bao-pham.jsonl"


def chrome():
    if os.environ.get("CHROME"):
        return os.environ["CHROME"]
    found = sorted(glob.glob(os.path.expanduser("~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/"
                                                "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")))
    if not found:
        sys.exit("No Chrome for Testing found: set CHROME to a Chrome or Chromium binary (npx playwright install chromium)")
    return found[-1]


def step_run():
    """Run the commands the terminal scenes show and keep their output."""
    run = os.path.join(V, "run"); os.makedirs(run, exist_ok=True)
    env = dict(os.environ, CREDIT_CACHE=os.path.join(V, "cache"))
    cli = [sys.executable, os.path.join(ROOT, "credit-profile")]
    for out, args in [("t_version.txt", ["--version"]), ("t_search.txt", ["search", AUTHOR]),
                      ("t_fetch.txt", ["fetch", "--openalex", OPENALEX_ID, "--limit", str(LIMIT), "-o", "eisen.jsonl"]),
                      ("t_profile.txt", ["profile", "eisen.jsonl"]),
                      (None, ["fetch", "--orcid", FT_ORCID, "--limit", "400", "-o", FT_FILE]),
                      ("t_ft_list.txt", ["fulltext", FT_FILE]),     # before: the works without roles
                      ("t_ft_fill.txt", ["fulltext", FT_FILE, os.path.join(ROOT, "examples", "fulltext", "text")])]:
        print("  credit-profile", " ".join(args))
        with open(os.path.join(run, out) if out else os.devnull, "w") as f:
            subprocess.run(cli + args, cwd=run, env=env, stdout=f, stderr=subprocess.STDOUT, check=True)
    print(open(os.path.join(run, "t_profile.txt")).read().split("\n\n")[0])


def sentences(text):
    return [s.strip() for s in re.findall(r"[^.!?]+[.!?]+", text)]


def step_voice():
    """Speak each scene's narration one sentence at a time, trimmed and joined with a fixed pause, so that every
    sentence's start is known exactly: captions and highlights are timed to it."""
    voice, rate = VOICES[VOICE]
    audio = os.path.join(W, "audio"); shutil.rmtree(audio, ignore_errors=True); os.makedirs(audio)
    items = json.load(open(os.path.join(HERE, "narration.json")))
    for it in items:
        pcm, it["sentences"] = b"", []
        for k, text in enumerate(sentences(it["text"])):
            spoken = text.replace("CRediT", "Credit").replace("JSON Lines", "Jason Lines").replace("pipx", "pip x")
            spoken = re.sub(r"\buv\b", "U V", spoken.replace("credit-profile", "credit profile"))
            aiff = os.path.join(audio, f"{it['id']}-{k}.aiff")
            subprocess.run(["say", "-v", voice, "-r", str(rate), "-o", aiff, spoken], check=True)
            trim = "silenceremove=start_periods=1:start_threshold=-50dB"   # leading silence; reversed for trailing
            raw = subprocess.run(["ffmpeg", "-v", "error", "-i", aiff, "-af", f"{trim},areverse,{trim},areverse",
                                  "-ar", "22050", "-ac", "1", "-f", "s16le", "-"], capture_output=True, check=True).stdout
            if pcm:
                pcm += bytes(2 * int(PAUSE * 22050))
            it["sentences"].append({"text": text, "at": round(len(pcm) / 2 / 22050, 3), "dur": round(len(raw) / 2 / 22050, 3)})
            pcm += raw
        with wave.open(os.path.join(audio, it["id"] + ".wav"), "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(22050); w.writeframes(pcm)
        it["dur"] = round(len(pcm) / 2 / 22050, 3)
        print(f"  {it['id']:10} {it['dur']:5.1f}s, {len(it['sentences'])} sentences")
    json.dump(items, open(os.path.join(W, "narration.json"), "w"), indent=1)


def step_shots():
    """Screenshots of the live article and the extension popup on it."""
    subprocess.run([sys.executable, os.path.join(ROOT, "extension", "build.py")], check=True, stdout=subprocess.DEVNULL)
    ext = os.path.join(V, "ext"); shutil.rmtree(ext, ignore_errors=True)
    shutil.copytree(os.path.join(ROOT, "extension", "dist", "chrome"), ext)
    m = json.load(open(os.path.join(ext, "manifest.json")))
    m["host_permissions"].append("https://elifesciences.org/*")   # recording only: stands in for the click that grants activeTab
    json.dump(m, open(os.path.join(ext, "manifest.json"), "w"))
    os.makedirs(os.path.join(V, "shots"), exist_ok=True)
    shutil.rmtree(os.path.join(V, "prof-shots"), ignore_errors=True)
    subprocess.run(["node", os.path.join(HERE, "shots.js"), chrome(), ROOT, V], check=True)
    # the extension's icon for the toolbar, and the offline-mode images (names blurred) for the offline scene
    shutil.copy(os.path.join(ROOT, "extension", "icons", "icon.svg"), os.path.join(V, "shots", "icon.svg"))
    for f in ("offline-overview.png", "offline-index.png"):
        shutil.copy(os.path.join(ROOT, "examples", "images", f), os.path.join(V, "shots", f))


def step_record():
    """Render every scene frame by frame (frames.txt, timeline.json)."""
    os.makedirs(os.path.join(V, "stage"), exist_ok=True)
    shutil.copy(os.path.join(HERE, "stage.html"), os.path.join(V, "stage", "stage.html"))   # it loads ../shots/
    shutil.rmtree(os.path.join(W, "prof-rec"), ignore_errors=True)
    subprocess.run(["node", os.path.join(HERE, "record.js"), chrome(), ROOT, V, W, str(LEAD), str(TAIL)], check=True)


def step_music():
    """Background music the length of the video, its layers changing at the scene boundaries."""
    tl = json.load(open(os.path.join(W, "timeline.json")))
    subprocess.run([sys.executable, os.path.join(HERE, "music.py"), os.path.join(W, "music.wav")] + [str(d) for d in tl], check=True)


def loudness(path):
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", path, "-af", "loudnorm=print_format=json", "-f", "null", "-"],
                       capture_output=True, text=True, check=True).stderr
    return float(re.search(r'"input_i"\s*:\s*"(-?[\d.]+)"', r).group(1))


def step_encode():
    """Narration padded to each scene's length, mixed with the music, then the frames at 25 fps with that audio."""
    tl = json.load(open(os.path.join(W, "timeline.json"))); narr = json.load(open(os.path.join(W, "narration.json")))
    ins, parts, lead = [], [], round(LEAD * 1000)
    for i, (n, d) in enumerate(zip(narr, tl)):
        ins += ["-i", os.path.join(W, "audio", n["id"] + ".wav")]
        parts.append(f"[{i}:a]aresample=48000,aformat=channel_layouts=stereo,adelay={lead}|{lead},apad=whole_dur={d:.3f},atrim=0:{d:.3f}[a{i}]")
    music = os.path.join(W, "music.wav"); ins += ["-i", music]
    m = len(narr)
    fc = (";".join(parts) + ";" + "".join(f"[a{i}]" for i in range(m)) + f"concat=n={m}:v=0:a=1,loudnorm=I=-16:TP=-1.5,asplit[voice][key];"
          # music: dotted-eighth echo, a few ms between the channels for width, level, ducked under the voice
          f"[{m}:a]aresample=48000,aecho=0.8:0.7:536|1072:0.22|0.1,volume={MUSIC_LUFS - loudness(music):.2f}dB,asplit[ml][mr];"
          "[mr]adelay=14[mr2];[ml][mr2]join=inputs=2:channel_layout=stereo[mus];"
          "[mus][key]sidechaincompress=threshold=0.03:ratio=3:attack=40:release=700[duck];"
          "[voice][duck]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.9[aout]")
    audio, out = os.path.join(W, "narration.m4a"), output()
    subprocess.run(["ffmpeg", "-y", "-v", "error"] + ins + ["-filter_complex", fc, "-map", "[aout]", "-c:a", "aac", "-b:a", "160k", audio], check=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", os.path.join(W, "frames.txt"), "-i", audio,
                    "-vf", "fps=25,format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-tune", "stillimage",
                    "-c:a", "copy", "-shortest", "-movflags", "+faststart", out], check=True)
    print("  wrote", os.path.relpath(out, ROOT))


def output():
    suffix = "" if VOICE == next(iter(VOICES)) else "-" + VOICE
    return os.path.join(ROOT, "docs", f"credit-profile-tutorial{suffix}.mp4")


def main():
    global VOICE, W
    args = sys.argv[1:]
    VOICE = next(iter(VOICES))
    if args[:1] == ["--voice"]:
        VOICE, args = args[1].lower(), args[2:]
        if VOICE not in VOICES:
            sys.exit(f"unknown voice {VOICE}; voices: {' '.join(VOICES)}")
    steps = args or STEPS
    bad = [s for s in steps if s not in STEPS]
    if bad:
        sys.exit(f"unknown step {bad[0]}; steps: {' '.join(STEPS)}")
    W = os.path.join(V, VOICE)
    os.makedirs(W, exist_ok=True)
    for s in STEPS:
        if s in steps:
            print(s); globals()["step_" + s]()


if __name__ == "__main__":
    main()
