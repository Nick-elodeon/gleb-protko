# Eval data for scripts/caption-timing-eval.ts (offline, not shipped). Real read speech from FLEURS test (CC-BY 4.0) — stream a part:
#   for L in lv_lv ru_ru en_us; do curl -fsSL https://huggingface.co/datasets/google/fleurs/resolve/main/data/$L/test.tsv -o $DATA/$L/test.tsv;
#     curl -fsSL https://huggingface.co/datasets/google/fleurs/resolve/main/data/$L/audio/test.tar.gz | tar xz -C $DATA/$L  (stop after ~60 files); done
# Builds ~70 s eval clips from FLEURS (CC-BY 4.0) utterances with known speech onsets. Usage: prep.py <fleurs-data-dir> <out-dir>
import sys, os, glob, json, csv
import numpy as np
from scipy.io import wavfile
src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
rng = np.random.default_rng(7)
R = 16000
def onset_offset(x):
    f = 160; n = len(x)//f
    db = 10*np.log10(np.mean(x[:n*f].reshape(n,f)**2, axis=1)+1e-12)
    floor, peak = np.percentile(db, 10), np.percentile(db, 99)
    thr = max(floor + 15, peak - 35)
    loud = np.where(db >= thr)[0]
    if len(loud) == 0: return None
    return loud[0]*f/R, (loud[-1]+1)*f/R
manifest = []
for L, lang in [("lv_lv","lv"),("ru_ru","ru"),("en_us","en")]:
    text, nsamp = {}, {}
    with open(f"{src}/{L}/test.tsv", encoding="utf8") as fh:
        for row in csv.reader(fh, delimiter="\t", quoting=csv.QUOTE_NONE):
            if len(row) > 5: text[row[1]] = row[2]; nsamp[row[1]] = int(row[5])
    files = sorted(glob.glob(f"{src}/{L}/test/*.wav"))
    pool = []
    for f in files:
        name = os.path.basename(f)
        if name not in text: continue
        try: r, x = wavfile.read(f)
        except Exception: continue
        if r != R or x.ndim != 1 or len(x) < R*3 or len(x) != nsamp[name]: continue
        x = x.astype(np.float32)
        oo = onset_offset(x)
        if not oo: continue
        pool.append((name, x, oo, text[name]))
    rng.shuffle(pool)
    for clip in range(2):
        parts, total, used = [], 0.0, []
        while pool and total < 66:
            name, x, (on, off), t = pool.pop()
            a = max(0, int((on-0.15)*R)); b = min(len(x), int((off+0.15)*R))
            seg = x[a:b] / (np.abs(x[a:b]).max()+1e-9) * 0.5
            gap = rng.uniform(0.15, 0.9)
            parts.append((seg, gap, on - a/R, off - a/R, t, name)); total += len(seg)/R + gap
        pcm, utts, at = [], [], 0.4
        pcm.append(np.zeros(int(0.4*R), np.float32))
        for seg, gap, on, off, t, name in parts:
            utts.append({"file": name, "start": round(at,3), "onset": round(at+on,3), "offset": round(at+off,3), "text": t, "dur": round(len(seg)/R,3)})
            pcm.append(seg); at += len(seg)/R
            pcm.append(np.zeros(int(gap*R), np.float32)); at += int(gap*R)/R
        clean = np.concatenate(pcm)
        for variant in ["clean", "noisy"]:
            y = clean.copy()
            if variant == "noisy":
                # room hum + broadband noise at ~15 dB below speech, like a phone in a shop
                sp = np.sqrt(np.mean(clean[np.abs(clean) > 0.01]**2))
                nz = rng.standard_normal(len(y)).astype(np.float32)
                nz = np.convolve(nz, np.ones(8)/8, mode="same")
                nz *= sp / (10**(15/20)) / (np.sqrt(np.mean(nz**2))+1e-9)
                t_ = np.arange(len(y))/R
                y = y + nz + 0.02*np.sin(2*np.pi*50*t_).astype(np.float32)
            else:
                y = y + rng.standard_normal(len(y)).astype(np.float32)*1e-4
            fn = f"{lang}{clip}-{variant}.wav"
            wavfile.write(f"{out}/{fn}", R, (np.clip(y, -1, 1)*32767).astype(np.int16))
            manifest.append({"clip": fn, "lang": lang, "variant": variant, "duration": round(len(y)/R,3), "utterances": utts})
        # each utterance alone (for the large-model reference word times)
        for i, (seg, gap, on, off, t, name) in enumerate(parts):
            wavfile.write(f"{out}/{lang}{clip}-u{i}.wav", R, (np.clip(seg + rng.standard_normal(len(seg)).astype(np.float32)*1e-4, -1, 1)*32767).astype(np.int16))
json.dump(manifest, open(f"{out}/manifest.json","w"), ensure_ascii=False, indent=1)
print(len(manifest), [ (m["clip"], m["duration"], len(m["utterances"])) for m in manifest])
