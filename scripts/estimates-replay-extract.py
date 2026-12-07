#!/usr/bin/env python3
"""Replay, step 1: real HomeStory sheets (office/smety/dump/*.tsv, a cell dump of Tame.xlsx) → a JSON fixture with what the sheet
says per group of windows («Detalizēti parametri»): window sizes (Loga platums / augstums), every table row (Nosaukums, Veids,
qty + formula, price, discount, sum), Montāžas maksa, Logu skaits and whether the group total multiplies by it, delivery D17 and
the total K12. Step 2 (estimates-replay.ts) turns this into suggestLines() inputs and compares.

Run: python3 -I scripts/estimates-replay-extract.py [dump_dir] [out.json]
"""
import json, os, re, sys

DUMP = sys.argv[1] if len(sys.argv) > 1 else "/home/claude/gp/office/smety/dump"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/estimates-replay-fixture.json"

def col2n(c):
    n = 0
    for ch in c: n = n * 26 + ord(ch) - 64
    return n
def n2col(n):
    s = ""
    while n: n, r = divmod(n - 1, 26); s = chr(65 + r) + s
    return s
def num(v):
    try: return float(v)
    except (TypeError, ValueError): return None

def load(fn):
    cells = {}
    for line in open(os.path.join(DUMP, fn), encoding="utf-8"):
        if line.startswith("#"): continue
        p = line.rstrip("\n").split("\t")
        if len(p) < 2: continue
        m = re.match(r"([A-Z]+)(\d+)$", p[0])
        if not m: continue
        cells[(m.group(1), int(m.group(2)))] = (p[1].replace("\\n", "\n"), p[2] if len(p) > 2 else "")
    return cells

def expand_shared(f, cells, col, row):
    """'=@K73: H73*I73*(1-J73)' is a shared formula; for quantities (H column) shared formulas are rare — return as is."""
    return f

def sheet(fn, name, si):
    cells = load(fn)
    g = lambda c, r: cells.get((c, r), ("", ""))
    maxrow = max((r for (_, r) in cells), default=0)
    out = {"si": si, "name": name, "file": fn}
    b4 = g("B", 4)[0]
    m = re.search(r"(\d{1,2})\.(\d{1,2})\.(\d{2,4})", b4)
    out["date"] = (f"{'20' + m.group(3) if len(m.group(3)) == 2 else m.group(3)}-{int(m.group(2)):02d}-{int(m.group(1)):02d}") if m else None
    out["K12"] = num(g("K", 12)[0]); out["K12f"] = g("K", 12)[1]
    out["D17"] = g("D", 17)[0]; out["D17f"] = g("D", 17)[1]
    out["D7"] = g("D", 7)[0]
    # group starts
    starts = sorted(r for (c, r), (v, f) in cells.items() if c == "C" and v.strip().startswith("Detalizēti parametri"))
    groups = []
    for gi, r0 in enumerate(starts):
        r1 = starts[gi + 1] if gi + 1 < len(starts) else maxrow + 1
        grp = {"row": r0}
        # total cell: row r0+1, the column right of 'Kopējā summa' label (H) — K or J
        tot = None
        for c in ("K", "J"):
            v, f = g(c, r0 + 1)
            if f or num(v) is not None: tot = (c, v, f); break
        grp["total"] = num(tot[1]) if tot else None
        grp["totalf"] = tot[2] if tot else ""
        grp["windows"] = num(g("D", r0 + 2)[0])
        grp["windowsRaw"] = g("D", r0 + 2)[0]
        mm = re.search(r"\*\$?D\$?(\d+)\s*$", grp["totalf"] or "")
        grp["mult"] = bool(mm)
        grp["kind"] = g("D", r0 + 1)[0]
        # room
        room = ""
        for rr in range(r0, min(r1, r0 + 10)):
            if g("F", rr)[0].strip().startswith("Istabas"):
                room = g("H", rr)[0] or g("G", rr)[0]
        grp["room"] = room
        # dims
        dims = {}
        for (c, r), (v, f) in cells.items():
            if c == "C" and r0 <= r < r1:
                lab = v.strip().lower()
                kind = "W" if "platums" in lab else ("H" if "augstums" in lab else None)
                if kind:
                    dv = num(g("D", r)[0])
                    dims[f"D{r}"] = {"k": kind, "v": dv, "f": g("D", r)[1], "note": g("E", r)[0]}
        grp["dims"] = dims
        # tables
        tables = []
        for r in range(r0, r1):
            for c in ("F", "E", "G"):
                if g(c, r)[0].strip() == "Nosaukums" and g(n2col(col2n(c) + 1), r)[0].strip() == "Veids":
                    cn = col2n(c)
                    hdr = [g(n2col(cn + i), r)[0].strip() for i in range(6)]
                    has_disc = hdr[4].startswith("Atlaide")
                    cq, cp, cd, cs = n2col(cn + 2), n2col(cn + 3), (n2col(cn + 4) if has_disc else None), n2col(cn + (5 if has_disc else 4))
                    rows = []
                    rr = r + 1
                    while rr < r1 and rr < r + 40:
                        if any(g(x, rr)[0].strip() in ("KOPĀ", "KOPA") for x in (n2col(cn + 3), n2col(cn + 2))): break
                        lab = g(c, rr)[0].strip(); veids = g(n2col(cn + 1), rr)[0].strip()
                        q, qf = g(cq, rr); p, pf = g(cp, rr)
                        d = num(g(cd, rr)[0]) if cd else None
                        s, sf = g(cs, rr)
                        if lab or veids or num(q) or num(s):
                            rows.append({"row": rr, "label": lab, "veids": veids, "qty": num(q), "qtyRaw": q, "qf": qf, "price": num(p), "pf": pf, "disc": d, "sum": num(s), "sf": sf})
                        rr += 1
                    kind = "fabric" if any(x["label"] in ("Audums", "Darbs") for x in rows) else "extra"
                    tables.append({"row": r, "kind": kind, "rows": rows, "sumCell": f"{cs}{rr}", "sum": num(g(cs, rr)[0])})
                    break
        grp["tables"] = tables
        # montage
        mont = None
        for (c, r), (v, f) in cells.items():
            if r0 <= r < r1 and v.strip().startswith("Montāžas maksa"):
                mv, mf = g(n2col(col2n(c) + 1), r)
                mont = {"v": num(mv), "f": mf, "raw": mv}
        grp["montage"] = mont
        groups.append(grp)
    out["groups"] = groups
    return out

idx = [l.rstrip("\n").split("\t") for l in open(os.path.join(DUMP, "index.tsv"), encoding="utf-8")][1:]
res = []
for i, name, fn, nc, st in idx:
    if int(i) < 2: continue  # the two empty templates
    res.append(sheet(fn, name, int(i)))
json.dump(res, open(OUT, "w"), ensure_ascii=False)
print(f"{len(res)} sheets, {sum(len(s['groups']) for s in res)} groups, {sum(len(t['rows']) for s in res for g in s['groups'] for t in g['tables'])} rows → {OUT}")
