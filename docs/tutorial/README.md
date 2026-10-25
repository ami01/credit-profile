# Tutorial video

[The video](https://github.com/ami01/credit-profile/releases/download/v0.1.0/credit-profile-tutorial.mp4) (about 3 minutes, 1080p, narrated and captioned, with background music) is attached to the
v0.1.0 release, not committed, with a second voiceover,
[`credit-profile-tutorial-daniel.mp4`](https://github.com/ami01/credit-profile/releases/download/v0.1.0/credit-profile-tutorial-daniel.mp4)
(British English, male). The scripts in this folder build them in `docs/`.
Every terminal screen is real output from the commands, and the report page and extension popup are real screenshots.

## Rebuild

Needs macOS (`say` for the voice), Node 22+, ffmpeg with libx264, and a headless Chrome
(`npx playwright install chromium`, or set `CHROME` to a Chrome/Chromium binary).

```
python3 docs/tutorial/make.py                 # all steps
python3 docs/tutorial/make.py record encode   # after editing stage.html or record.js
python3 docs/tutorial/make.py --voice daniel voice record music encode   # the other voiceover
```

Voices are listed in `VOICES` in `make.py` (any `say -v '?'` voice works). The first one makes `credit-profile-tutorial.mp4`,
and the others add their name to the file name. Each voice has its own timing, so `voice`, `record`, `music` and `encode`
run for each one, and their files go to `build/<voice>/`.

| Step | What it does | Files in `build/` |
|---|---|---|
| `run` | runs `search`, `fetch` and `profile` for the demo author, and `fetch` + `fulltext` on `examples/fulltext/text` for the full-text scene (network) | `run/t_*.txt`, `run/*.jsonl` |
| `voice` | speaks `narration.json` one sentence at a time, trims each and joins them with a 0.3 s pause, so every sentence's start is exact | `<voice>/audio/`, `<voice>/narration.json` |
| `shots` | screenshots the live eLife article and the extension popup on it (network); copies the icon and `examples/images/offline-*.png` | `ext/`, `shots/` |
| `record` | renders each scene in headless Chrome, one frame per change; captions change at sentence starts | `<voice>/frames/`, `frames.txt`, `timeline.json` |
| `music` | composes the background music to the scenes' lengths (`music.py`) | `<voice>/music.wav` |
| `encode` | mixes the narration with the music (ducked under the voice) and joins it to the frames | `<voice>/narration.m4a`, then the video in `docs/` |

`build/` is not committed. Set `OPENALEX_MAILTO` for the `run` step, as for normal use.

## Files

- `narration.json`: what is said in each of the 9 scenes. Captions are its sentences.
- `stage.html`: the title, install, terminal, extension and outro scenes (1280×720, captured at 1.5×).
- `record.js`: the director. Ties highlights and page changes to words in the narration (`at("profile", "Supervision stands")`):
  the start of that sentence, plus the words' share of it.
- `music.py`: the background music, written for this video (no licence needed): 84 bpm ambient in A minor; pad, bass,
  arpeggio and ticks enter and leave at scene changes. Its level is `MUSIC_LUFS` in `make.py`.
- `offline_images.js`: the blurred report-page images of an offline profile (`examples/images/`), shown in the offline scene.
- `shots.js`, `cdp.js`: screenshots and a small Chrome DevTools Protocol driver.

## When things change

- New CLI output: run `run`, then check `t_profile.txt`. The narration names numbers from it ("Fifteen of his eighty",
  "Supervision stands out"), and the highlights in `record.js` look for lines in it.
- The report page's layout: `shots` prints where each section starts, and the scroll stops in `record.js` (scene 5) use those positions.
- The popup: the ring around "Collect this paper" in `stage.html` (`ext()`) uses fixed coordinates.
