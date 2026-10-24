#!/usr/bin/env python3
"""Background music for the tutorial, composed here so it needs no licence: slow ambient tech, 84 bpm, A minor.

    python3 music.py OUT.wav SCENE_SECONDS...

One 4-chord loop (Am9, Fmaj9, Cmaj7, G6sus) is rendered per layer into a circular buffer, so release tails wrap
and the loop tiles seamlessly. The layers (pad, bass, arpeggio, ticks) come in and out at scene boundaries.
Standard library only; 22.05 kHz mono (make.py adds echo, stereo width and ducking under the voice)."""
import array, math, random, sys, wave

SR = 22050
BEAT = 60 / 84
CHORD = 8 * BEAT                       # two bars per chord
CHORDS = [[57, 60, 64, 67, 71],        # Am9
          [53, 57, 60, 64, 67],        # Fmaj9
          [48, 55, 59, 62, 64],        # Cmaj7 (add9)
          [55, 59, 62, 64, 69]]        # G6sus
BASS = [45, 41, 36, 43]
LOOP = int(len(CHORDS) * CHORD * SR)


def hz(m):
    return 440 * 2 ** ((m - 69) / 12)


def add(buf, start, n, f):
    """buf[start + i] += f(i / SR) for i < n, wrapping around the loop."""
    for i in range(n):
        buf[(start + i) % LOOP] += f(i / SR)


def pad():
    buf = array.array("d", bytes(8 * LOOP)); tau = 2 * math.pi
    for c, notes in enumerate(CHORDS):
        start, hold = int(c * CHORD * SR), CHORD
        for m in notes:
            f1, f2 = hz(m) * 2 ** (4 / 1200), hz(m) * 2 ** (-4 / 1200)
            def env(t):
                a = min(1, t / 1.8)
                return a if t < hold else a * math.exp(-(t - hold) / 1.0)
            add(buf, start, int((hold + 4) * SR),
                lambda t: env(t) * (math.sin(tau * f1 * t) + math.sin(tau * f2 * t) + 0.2 * math.sin(tau * 2 * f1 * t)))
    return buf


def bass():
    buf = array.array("d", bytes(8 * LOOP)); tau = 2 * math.pi
    for c, root in enumerate(BASS):
        f = hz(root)
        for k in range(4):                                       # half-note pulses
            start = int((c * CHORD + k * 2 * BEAT) * SR)
            add(buf, start, int(2.4 * SR), lambda t: min(1, t / 0.03) * math.exp(-t / 0.9) * (math.sin(tau * f * t) + 0.3 * math.sin(tau * 2 * f * t)))
    return buf


def arp():
    buf = array.array("d", bytes(8 * LOOP)); tau = 2 * math.pi
    order = [0, 2, 4, 1, 3, 2, 4, 3]
    for c, notes in enumerate(CHORDS):
        for k in range(16):                                      # eighth notes
            f = hz(notes[order[k % 8]] + 12 + (12 if k % 8 == 6 else 0))
            start = int((c * CHORD + k * BEAT / 2) * SR)
            add(buf, start, int(1.1 * SR), lambda t: min(1, t / 0.006) * math.exp(-t / 0.22) * (math.sin(tau * f * t) + 0.25 * math.sin(tau * 3 * f * t)))
    return buf


def ticks():
    buf = array.array("d", bytes(8 * LOOP)); rnd = random.Random(7)
    for k in range(int(len(CHORDS) * CHORD / (BEAT / 4))):      # sixteenths, accent on the off-beat eighth
        start, amp = int(k * BEAT / 4 * SR), (1.0 if k % 4 == 2 else 0.35)
        prev = [0.0]
        def f(t):
            x = rnd.uniform(-1, 1); y = x - prev[0]; prev[0] = x      # differenced noise: a bright tick
            return amp * math.exp(-t / 0.012) * y
        add(buf, start, int(0.08 * SR), f)
    return buf


def main():
    out, scenes = sys.argv[1], [float(x) for x in sys.argv[2:]]
    total = sum(scenes)
    starts = [sum(scenes[:i]) for i in range(len(scenes))]
    # layer: (loop, level, [(from, to)] seconds where it plays); scenes: title, install, fetch, profile, report, fulltext, extension, outro
    layers = [(pad(), 0.09, [(0, total)]),
              (bass(), 0.25, [(starts[1] - 2, starts[7] + 4)]),
              (arp(), 0.16, [(starts[1], starts[7])]),
              (ticks(), 0.05, [(starts[2], starts[7] - 1)])]
    ramp = 2.0

    def gain(t, spans):
        g = 0.0
        for a, b in spans:
            g = max(g, min(1, max(0, (t - a) / ramp)) * min(1, max(0, (b - t) / ramp)))
        return g
    n = int(total * SR)
    mix = array.array("d", bytes(8 * n))
    for loop, level, spans in layers:
        for i in range(0, n, 256):                              # gain per block of 256 samples
            g = level * gain(i / SR, spans)
            if g:
                for j in range(i, min(n, i + 256)):
                    mix[j] += g * loop[j % LOOP]
    fade_in, fade_out = 3 * SR, 5 * SR
    for i in range(min(fade_in, n)):
        mix[i] *= i / fade_in
    for i in range(min(fade_out, n)):
        mix[n - 1 - i] *= i / fade_out
    peak = max(abs(x) for x in mix) or 1
    pcm = array.array("h", (int(32767 * 0.9 * x / peak) for x in mix))
    with wave.open(out, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
    print(f"  {total:.1f}s of music")


if __name__ == "__main__":
    main()
