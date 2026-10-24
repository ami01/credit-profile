# Tutorial video

[The video](https://github.com/ami01/credit-profile/releases/download/v0.1.0/credit-profile-tutorial.mp4) (about 2.5 minutes, 1080p, narrated and captioned, with background music) is attached to the
v0.1.0 release, not committed. The scripts in this folder build it as `docs/credit-profile-tutorial.mp4`.
Every terminal screen is real output from the commands, and the report page and extension popup are real screenshots.

## Rebuild

Needs macOS (`say` for the voice), Node 22+, ffmpeg with libx264, and a headless Chrome
(`npx playwright install chromium`, or set `CHROME` to a Chrome/Chromium binary).

```
python3 docs/tutorial/make.py                 # all steps
python3 docs/tutorial/make.py record encode   # after editing stage.html or record.js
```

| Step | What it does | Files in `build/` |
|---|---|---|
| `run` | runs `search`, `fetch`, `profile` and `fulltext` for the demo author (network) | `run/t_*.txt`, `run/eisen.jsonl` |
| `voice` | speaks `narration.json` with the Samantha voice and stores each scene's length | `audio/`, `narration.json` |
| `shots` | screenshots the live eLife article and the extension popup on it (network) | `ext/`, `shots/` |
| `record` | renders each scene in headless Chrome, one frame per change, timed to the narration | `frames/`, `frames.txt`, `timeline.json` |
| `music` | composes the background music to the scenes' lengths (`music.py`) | `music.wav` |
| `encode` | mixes the narration with the music (ducked under the voice) and joins it to the frames | `narration.m4a`, then `docs/credit-profile-tutorial.mp4` |

`build/` is not committed. Set `OPENALEX_MAILTO` for the `run` step, as for normal use.

## Files

- `narration.json`: what is said in each of the 8 scenes. Captions are its sentences.
- `stage.html`: the title, install, terminal, extension and outro scenes (1280×720, captured at 1.5×).
- `record.js`: the director. Ties highlights and page changes to words in the narration (`at("profile", "Supervision stands")`).
- `music.py`: the background music, written for this video (no licence needed): 84 bpm ambient in A minor; pad, bass,
  arpeggio and ticks enter and leave at scene changes. Its level is `MUSIC_LUFS` in `make.py`.
- `shots.js`, `cdp.js`: screenshots and a small Chrome DevTools Protocol driver.

## When things change

- New CLI output: run `run`, then check `t_profile.txt`. The narration names numbers from it ("Fifteen of his eighty",
  "Supervision stands out"), and the highlights in `record.js` look for lines in it.
- The report page's layout: `shots` prints where each section starts, and the scroll stops in `record.js` (scene 5) use those positions.
- The popup: the ring around "Collect this paper" in `stage.html` (`ext()`) uses fixed coordinates.
