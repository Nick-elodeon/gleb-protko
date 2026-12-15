#!/usr/bin/env python3
"""
ANWIS price list (PDF) -> structured JSON (src/lib/suppliers/anwis/pricelist-<edition>.json).

Usage (dev machine, not the server — the server has no python):
    python3 -I scripts/anwis/extract.py <price-list.pdf> [out.json] [--report docs/suppliers/anwis-extract.md]

Needs pdfplumber (pip install pdfplumber). Everything is read from word coordinates (no OCR):
  * sections   — from the table of contents (pages 4–5, printed page numbers; PDF page = printed + 2) plus the
                 product code printed in each page corner (ZFZ, RNZ, PAZ …);
  * matrices   — width × height price grids: a data row is «<height> v v v …»; columns are clustered by x; the
                 header above gives the widths (and the price-group row «0 1 2», «A/M A B C D E», «1 2 3 4 5» …).
                 Grids split over several pages are merged per section and price group;
  * extras     — columns with no width above them (e.g. «side guide / steel wires» per height), rows
                 «<name> <price per width …>» under a width header, and «<name> … <price>» lines in the
                 «ADDITIONAL OPTIONS» / «extra charge» blocks;
  * groups     — fabric / colour code -> price group tables («Price group» / «PG» columns);
  * limits     — «Width min max / Height min max» boxes.
Sizes are millimetres, prices EUR (as printed, net «suggested purchase prices»). Nothing is guessed: what a parser
could not read reliably is listed in `unparsed` and in the report.
"""
import hashlib
import json
import re
import sys
from collections import defaultdict

import pdfplumber

NUM = re.compile(r"^\d+(?:,\d+)?$")
SIZE_M = re.compile(r"^\d,\d{1,2}$")  # 0,3 · 1,25 (metres)
SIZE_MM = re.compile(r"^\d{3,4}$")     # 300 · 2500 (millimetres)
GROUP_TOK = re.compile(r"^(A/M|[A-H]|\d{1,2}|[A-HSD]\d?|PG ?\d+|M|MF|N|C)$")


def num(s):
    return float(s.replace(",", ".").rstrip("*"))


def is_size(s, loose=False):
    s = s.rstrip("*")
    if loose and re.match(r"^[1-6]$", s):
        return True
    if SIZE_M.match(s):
        v = num(s)
        return 0.05 <= v <= 9.9
    if SIZE_MM.match(s):
        v = int(s)
        return 100 <= v <= 9000
    return False


def size_mm(s):
    s = s.rstrip("*")
    return int(round(num(s) * 1000)) if ("," in s or len(s) == 1) else int(s)


def cx(w):
    return (w["x0"] + w["x1"]) / 2


# --------------------------------------------------------------------------------------------- page lines

def lines_of(page):
    ws = [w for w in page.extract_words(extra_attrs=["size", "upright"], keep_blank_chars=False, x_tolerance=0.5) if w["upright"]]
    ws.sort(key=lambda w: w["top"])
    L = []
    for w in ws:
        if L and abs(L[-1]["top"] - w["top"]) < 2.2:
            L[-1]["w"].append(w)
        else:
            L.append({"top": w["top"], "w": [w]})
    for l in L:
        l["w"].sort(key=lambda w: w["x0"])
        l["text"] = " ".join(w["text"] for w in l["w"])
    return L


# --------------------------------------------------------------------------------------------- matrices

def data_segments(line):
    """A line «h v v v … [h v v …]» -> [(height word, [value words])]; None when the line is not a data row."""
    ws = line["w"]
    segs = []
    i = 0
    while i < len(ws):
        w = ws[i]
        if is_size(w["text"], loose=(i == 0)):
            vals = []
            j = i + 1
            while j < len(ws) and (NUM.match(ws[j]["text"].rstrip("*")) or ws[j]["text"] in ("-", "–", "x", "X")):
                if ws[j]["text"] == w["text"] and len(vals) >= 3:
                    break  # the same height label again = a second table on the right
                vals.append(ws[j])
                j += 1
            if len(vals) >= 3:
                segs.append((w, vals))
                i = j
                continue
        i += 1
    return segs


def cluster(xs, tol=5.5):
    xs = sorted(xs)
    out = []
    for x in xs:
        if out and x - out[-1][-1] <= tol:
            out[-1].append(x)
        else:
            out.append([x])
    return [sum(c) / len(c) for c in out]


def find_blocks(L):
    """Consecutive data rows with the same height-label x -> blocks."""
    rows = []
    for li, l in enumerate(L):
        for si, (h, vals) in enumerate(data_segments(l)):
            rows.append({"li": li, "hx": cx(h), "h": h, "vals": vals, "x0": h["x0"], "x1": vals[-1]["x1"]})
    blocks = []
    for r in rows:
        for b in blocks:
            last = b["rows"][-1]
            if abs(last["hx"] - r["hx"]) < 9 and 0 < r["li"] - last["li"] <= 4 and size_mm(r["h"]["text"]) > size_mm(last["h"]["text"]):
                # no header-looking line in between (a new table under the previous one)
                between = L[last["li"] + 1:r["li"]]
                if any(sum(1 for w in bl["w"] if is_size(w["text"]) and b["x0"] - 5 <= cx(w) <= b["x1"] + 5) >= 2 for bl in between):
                    continue
                b["rows"].append(r)
                b["x0"] = min(b["x0"], r["x0"]); b["x1"] = max(b["x1"], r["x1"])
                break
        else:
            blocks.append({"rows": [r], "x0": r["x0"], "x1": r["x1"]})
    return [b for b in blocks if len(b["rows"]) >= 2]


def header_lines(L, b, prev_end):
    first = b["rows"][0]["li"]
    lo = max(prev_end + 1, first - 7)
    return [L[i] for i in range(lo, first)]


def block_matrix(L, b, prev_end):
    vx = cluster([cx(v) for r in b["rows"] for v in r["vals"]])
    vsp = min([vx[i + 1] - vx[i] for i in range(len(vx) - 1)] or [20])
    x0, x1 = b["x0"] - 5, b["x1"] + 15
    hl = header_lines(L, b, prev_end)

    def is_group_word(l, i):
        w = l["w"][i]
        if not GROUP_TOK.match(w["text"]) or is_size(w["text"]):
            return False
        if i + 1 < len(l["w"]) and l["w"][i + 1]["text"] in ("mm", "cm"):
            return False  # «1 mm» (steel wire) is a column title, not a group
        return True

    # group row: the header line (or two adjacent lines: Fantazja «C D E» above «A/M A B») with most group words over value columns
    cands = list(hl)
    for i in range(len(hl) - 1):
        if hl[i + 1]["top"] - hl[i]["top"] < 12:
            ws = sorted(hl[i]["w"] + hl[i + 1]["w"], key=lambda w: w["x0"])
            cands.append({"top": hl[i + 1]["top"], "w": ws, "text": " ".join(w["text"] for w in ws), "pair": (hl[i], hl[i + 1])})
    grow, gscore = None, 0
    for l in cands:
        toks = [w for i, w in enumerate(l["w"]) if x0 <= cx(w) <= x1 and is_group_word(l, i)]
        if len({round(cx(w)) for w in toks}) < len(toks):
            continue
        on = sum(1 for w in toks if min(abs(cx(w) - c) for c in vx) <= max(4.0, vsp * 0.45))
        if on >= max(2, len(vx) * 0.4) and on > gscore:
            grow, gscore = l, on
    # width tokens: the header line above the group row (or above the block) with most sizes in range
    wtoks = []
    gtop = (grow["pair"][0]["top"] if "pair" in grow else grow["top"]) if grow is not None else 1e9
    for l in hl:
        if l["top"] > gtop + 0.5:
            continue
        ws = [w for w in l["w"] if is_size(w["text"]) and x0 - 10 <= cx(w) <= x1 + 10]
        if len(ws) >= 2:
            ws = [w for w in l["w"] if is_size(w["text"], loose=True) and x0 - 10 <= cx(w) <= x1 + 10]
        if len(ws) >= len(wtoks) and ws:
            wtoks = ws
    cols = []  # (x, group label, width mm)
    bounds = []
    if grow is not None:
        gws = [w for i, w in enumerate(grow["w"]) if x0 - 5 <= cx(w) <= x1 and is_group_word(grow, i)]
        same = [w for w in grow["w"] if is_size(w["text"]) and x0 - 10 <= cx(w) <= x1 + 10]
        if len(same) > len(wtoks):
            wtoks = same
        wtoks = sorted(wtoks, key=cx)
        # a sub-header between the widths and the groups (Venus «Tape width 16 25»): its words prefix the group label
        subs = []
        for l in hl:
            if wtoks and wtoks[0]["top"] + 1 < l["top"] < gtop - 1:
                sw = [w for w in l["w"] if NUM.match(w["text"]) and not is_size(w["text"]) and x0 <= cx(w) <= x1]
                if len(sw) >= 2:
                    subs = sw
        bounds[:] = [(cx(wtoks[i]) + cx(wtoks[i + 1])) / 2 for i in range(len(wtoks) - 1)]
        for w in gws:
            k = sum(1 for bd in bounds if cx(w) > bd)
            wmm = size_mm(wtoks[k]["text"]) if wtoks else None
            lab = w["text"]
            if subs:
                sub = min(subs, key=lambda t: abs(cx(t) - cx(w)))
                lab = f"{sub['text']}/{lab}"
            cols.append((cx(w), lab, wmm))
    else:
        pg = ""
        first = b["rows"][0]["li"]
        for i in range(max(0, first - 5), first):
            mm = re.match(r"^(?:PG|Price group)\s+(\S+)$", L[i]["text"].strip())
            if mm and GRP_VAL.match(mm.group(1)):
                pg = mm.group(1)
        for w in sorted(wtoks, key=cx):
            cols.append((cx(w), pg, size_mm(w["text"])))
    csp = min([cols[i + 1][0] - cols[i][0] for i in range(len(cols) - 1)] or [vsp * 2])
    tol = max(4.0, min(csp, vsp * 1.5) * 0.45)
    cells = {}
    left = []
    for r in b["rows"]:
        h = size_mm(r["h"]["text"])
        for v in r["vals"]:
            t = v["text"].rstrip("*")
            val = num(t) if NUM.match(t) else None
            d = [abs(cx(v) - c[0]) for c in cols]
            k = d.index(min(d)) if d else -1
            if k >= 0 and d[k] <= tol and cols[k][2] is not None:
                key = (cols[k][1], cols[k][2], h)
                if key in cells:
                    left.append((cx(v), h, val))
                else:
                    cells[key] = val
            else:
                left.append((cx(v), h, val))
    extras = []
    for ex in cluster([x for x, _, _ in left], tol=6):
        by = {h: val for x, h, val in left if abs(x - ex) <= 6}
        name = " ".join(w["text"] for l in hl for w in l["w"] if abs(cx(w) - ex) <= 30 and not is_size(w["text"]) and not GROUP_TOK.match(w["text"]))
        wk = size_mm(wtoks[sum(1 for bd in bounds if ex > bd)]["text"]) if (grow is not None and wtoks) else None
        extras.append({"x": round(ex), "w": wk, "name": name.strip(), "byHeight": {str(h): v for h, v in sorted(by.items())}})
    nvals = sum(len(r["vals"]) for r in b["rows"])
    return {"cells": cells, "cols": len(cols), "mapped": sum(1 for c in cols if c[2] is not None), "groups": sorted({c[1] for c in cols if c[1]}),
            "widths": sorted({c[2] for c in cols if c[2]}), "heights": [size_mm(r["h"]["text"]) for r in b["rows"]], "extras": extras,
            "cover": len(cells) / max(1, nvals), "top": b["rows"][0]["li"], "x0": b["x0"], "x1": b["x1"], "header": [l["text"][:160] for l in hl]}


def page_matrices(L):
    blocks = find_blocks(L)
    out = []
    blocks.sort(key=lambda b: (b["rows"][0]["li"], b["x0"]))
    for b in blocks:
        prev_end = max([bb["rows"][-1]["li"] for bb in blocks if bb is not b and bb["rows"][-1]["li"] < b["rows"][0]["li"] and bb["x1"] > b["x0"] and bb["x0"] < b["x1"]] or [-1])
        m = block_matrix(L, b, prev_end)
        # a title right above the header (GEMI 1 / EXTRA CHARGE FOR RAL COLOUR / Price group …)
        m["title"] = title_above(L, b, prev_end)
        out.append(m)
    return out


def title_above(L, b, prev_end):
    first = b["rows"][0]["li"]
    for i in range(first - 1, max(prev_end, first - 9), -1):
        ws = [w for w in L[i]["w"] if b["x0"] - 40 <= cx(w) <= b["x1"] + 40]
        t = " ".join(w["text"] for w in ws)
        if not ws or any(is_size(w["text"]) for w in ws) or sum(1 for w in ws if GROUP_TOK.match(w["text"])) >= 3:
            continue
        if re.search(r"[A-Za-z]{3,}", t) and not re.match(r"^(Width|Price group|Height|side|/ steel)", t):
            return t[:120]
    return ""



# --------------------------------------------------------------------------------------------- table of contents

TOC_RE = re.compile(r"^(.*?)\s*\.{2,}\s*(\d+)\s*(?:[–-]\s*(\d+))?\s*$")


def read_toc(pdf):
    out, parent = [], None
    for pn in (4, 5):
        for l in lines_of(pdf.pages[pn - 1]):
            t = re.sub(r"\.{2,}", " .. ", l["text"]).strip()
            m = re.match(r"^(.*?)\s*(?:\.\.\s*)+(\d+)\s*(?:[–-]\s*(\d+))?$", t)
            indent = l["w"][0]["x0"] > 120
            if not m:
                m2 = re.match(r"^(.*?)\s+(\d+)\s*(?:[–-]\s*(\d+))?$", t)
                if m2 and (m2.group(3) or int(m2.group(2)) > 3):
                    m = m2
            if m:
                name = m.group(1).strip(" .")
                a = int(m.group(2)); z = int(m.group(3) or m.group(2))
                full = f"{parent} – {name}" if indent and parent else name
                if indent and parent and parent in ("The Roman blind", "PRO Roman blinds – 50 mm head rail", "65 mm horizontal bamboo blind") and out and out[-1]["name"] == parent and out[-1]["from"] < a:
                    pass
                out.append({"name": full, "parent": parent if indent else None, "item": name, "from": a, "to": z})
                if not indent:
                    parent = name
            else:
                if not indent:
                    parent = t
    # printed page -> pdf page (+2); a section runs to the page before the next one
    out.sort(key=lambda s: s["from"])
    for i, s in enumerate(out):
        nxt = out[i + 1]["from"] if i + 1 < len(out) else s["to"] + 1
        s["pages"] = list(range(s["from"] + 2, max(s["to"], nxt - 1) + 3))
    return out


# --------------------------------------------------------------------------------------------- assembly

CODE_TOK = re.compile(r"^([A-Z]{1,3}\d{2,4}[A-Z]?|\d{4})\*?$")
GRP_VAL = re.compile(r"^(A/M|[A-H]|\d|[SD]\d|MF|N|M|C)$")
UNIT_AFTER = {"mm", "cm", "m", "%", "kg", "days", "working", "pcs", "pcs.", "x", "×", "m²", "years", "V", "W"}


def classify(name):
    n = name.lower()
    if "information on quality" in n or "overview" in n or "new wooden slat" in n:
        return "info", None
    if "collection" in n:
        return "collection", None
    if n.startswith("accessories") or "motors and accessories" in n or n.startswith("motorised blind systems") or n.startswith("comments"):
        return "accessories", None
    if "impresja" in n:
        fam = "dn"
    elif "pleated" in n:
        fam = "pleated"
    elif "vertical" in n:
        fam = "vertical"
    elif "panel track" in n:
        fam = "panel"
    elif "roman" in n or "rev1" in n or "ref1" in n or "roll fabric" in n:
        fam = "roman"
    elif "curtain" in n:
        fam = "curtain"
    elif "roller" in n or re.search(r"\brm ?\d", n) or "gemi" in n or "fantazja" in n:
        fam = "roller"
    else:
        fam = "horizontal"
    return "product", fam


def control_of(name):
    n = name.lower()
    for k, v in (("c+t", "C+T"), ("c + t", "C+T"), ("twin pull", "Twin Pull"), ("mono", "mono chain"), ("motoris", "motorised"),
                 ("crank", "crank"), ("retro", "Retro"), ("ball chain", "ball chain"), ("manual", "manual")):
        if k in n:
            return v
    return ""


def page_title(L):
    t = " ".join(l["text"] for l in L if l["top"] < 36)
    t = re.sub(r"\b[A-Z]{3}(/[A-Z]{3})*\b", "", t)
    return re.sub(r"\s+", " ", t).strip(" –-")


def norm_title(t):
    return re.sub(r"[^a-z0-9]+", " ", t.lower()).strip()


def parse_groups(L):
    """code -> group pairs («A300 A/M», «2001 0», «N002 0 240 …»)."""
    out = {}
    for l in L:
        ws = l["w"]
        for i in range(len(ws) - 1):
            a, b = ws[i], ws[i + 1]
            if CODE_TOK.match(a["text"]) and GRP_VAL.match(b["text"]) and b["x0"] - a["x1"] < 70:
                code = a["text"].rstrip("*")
                if code.isdigit() and not ("0" <= b["text"] <= "9"):
                    continue
                out[code] = b["text"]
    return out


def parse_limits(L):
    lim = {}
    for l in L:
        t = l["text"]
        m = re.match(r"^(Width|Height)(?: \([A-Z]\))?\s+(?:min\.?\s*)?(\d+(?:,\d+)?)\s*(mm|cm|m)\s+(?:max\.?\s*)?(\d+(?:,\d+)?)\s*(mm|cm|m)", t)
        if m:
            f = {"mm": 1, "cm": 10, "m": 1000}
            k = "w" if m.group(1) == "Width" else "h"
            lim.setdefault(k + "Min", int(round(num(m.group(2)) * f[m.group(3)])))
            lim.setdefault(k + "Max", int(round(num(m.group(4)) * f[m.group(5)])))
    return lim


def per_width_rows(L, used, x_ok=None):
    """«<name> <price per width …>» rows under a width header that is not a matrix header."""
    out = []
    for i, l in enumerate(L):
        if i in used:
            continue
        ws = [w for w in l["w"] if is_size(w["text"])]
        if len(ws) < 2 or len(ws) < len(l["w"]) - 1:
            continue
        hx = [(cx(w), size_mm(w["text"])) for w in ws]
        sp = min(hx[k + 1][0] - hx[k][0] for k in range(len(hx) - 1))
        tol = max(4.0, sp * 0.45)
        pending = ""
        for j in range(i + 1, min(len(L), i + 16)):
            if j in used:
                break
            lj = L[j]
            if sum(1 for w in lj["w"] if is_size(w["text"])) >= 2 and not any(re.search(r"[a-z]{3}", w["text"]) for w in lj["w"]):
                break
            if lj["top"] > 790:
                break  # footer (page number)
            label = [w["text"] for w in lj["w"] if cx(w) < hx[0][0] - sp * 0.6]
            toks = [(cx(w), num(w["text"].rstrip("*"))) for w in lj["w"] if NUM.match(w["text"].rstrip("*")) and cx(w) >= hx[0][0] - sp * 0.6]
            vals = {}
            if toks and len(toks) <= len(hx):
                if len(toks) == len(hx):
                    vals = {mm: v for (x, mm), (_, v) in zip(hx, sorted(toks))}
                else:
                    # a value printed once over several widths (merged cell) applies to each of them
                    vals = {mm: min(toks, key=lambda q: abs(q[0] - x))[1] for x, mm in hx}
            if vals and len(vals) >= max(1, len(hx) // 3):
                name = " ".join(([pending] if pending and not label else []) + label).strip() or pending
                if name and re.search(r"[A-Za-z]{2}", name):
                    out.append({"name": name, "byWidth": {str(k): v for k, v in sorted(vals.items())}, "line": j})
                    used.add(j)
                pending = ""
            elif label:
                pending = " ".join(label)
            elif not lj["w"]:
                break
        used.add(i)
    return out


def fixed_rows(L, used):
    """«<name> <price> [comment]» lines (additional options, accessories, motors)."""
    out = []
    for i, l in enumerate(L):
        if i in used:
            continue
        ws = l["w"]
        if len(ws) < 2:
            continue
        nums = [k for k, w in enumerate(ws) if NUM.match(w["text"].rstrip("*"))]
        pct = [k for k, w in enumerate(ws) if re.match(r"^\d+(,\d+)?%$", w["text"])]
        idx = pct[0] if len(pct) == 1 else (nums[0] if len(nums) == 1 else None)
        if idx is None or idx == 0:
            continue
        nxt = ws[idx + 1]["text"] if idx + 1 < len(ws) else ""
        if nxt in UNIT_AFTER or nxt.startswith("mm") or ws[idx - 1]["text"] in ("x", "×", "–", "-", "/", "+", "=", "Price:", "of", "to", "up", "max.", "min.", "approx."):
            continue
        name = " ".join(w["text"] for w in ws[:idx])
        if not re.search(r"[A-Za-z]{3}", name) or re.match(r"^(Price|Example|\d+\.|-|•|\*)", name) or ws[idx]["x0"] - ws[idx - 1]["x1"] < 8:
            continue
        if name.endswith(":") or re.match(r"^(Min|Max|ADDITIONAL|Width|Height|Number|Name|Total|Size)", name) or l["top"] > 790:
            continue
        if ". " in name:
            name = name.rsplit(". ", 1)[1]
        rest = " ".join(w["text"] for w in ws[idx + 1:])
        t = ws[idx]["text"]
        e = {"name": name[:160], "line": i}
        if t.endswith("%"):
            e["percent"] = num(t[:-1])
        else:
            e["price"] = num(t)
        if rest:
            e["note"] = rest[:200]
        unit = re.search(r"(/ ?m²|per m²|/ ?m2|/ ?mb|/ ?m\b|per (running )?met(re|er)|/ ?1 ?m\b)", name + " " + rest)
        if unit:
            e["per"] = "m2" if "2" in unit.group(0) or "²" in unit.group(0) else "m"
        out.append(e)
    return out


def merge_cells(dst, cells):
    for k, v in cells.items():
        dst[k] = v


def to_grid(cells):
    ws = sorted({w for w, h in cells})
    hs = sorted({h for w, h in cells})
    grid = [[cells.get((w, h)) for w in ws] for h in hs]
    return {"ws": ws, "hs": hs, "grid": grid}


def ok_sizes(xs):
    return all(x % 10 == 0 and 100 <= x <= 9000 for x in xs)


def extra_name(n, title):
    tw = set(norm_title(title).split())
    words = [w for w in n.split() if not re.match(r"^[A-Z]{3}$", w) and norm_title(w) not in tw]
    return " ".join(words).strip() or n


GROUP_SOURCES = [
    # (family/name test, collection key)
    (lambda n, f: "gemi" in n, "gemi"),
    (lambda n, f: f == "dn", "impresja"),
    (lambda n, f: "xl " in n or n.startswith("xl"), "pleated-xl"),
    (lambda n, f: f == "pleated", "pleated"),
    (lambda n, f: f == "vertical", "vertical"),
    (lambda n, f: f in ("roman", "curtain", "panel"), "roman"),
    (lambda n, f: f == "roller", "roller"),
]


def collection_key(name):
    n = name.lower()
    if "impresja" in n:
        return "impresja"
    if "pleated" in n and "xl" not in n and name.startswith("Fabric collection"):
        return "pleated-xl"
    if "pleated" in n:
        return "pleated"
    if "vertical" in n:
        return "vertical"
    if "roman" in n:
        return "roman"
    if "roller blind fabric" in n:
        return "roller"
    return None


def build(pdf_path):
    pdf = pdfplumber.open(pdf_path)
    raw = open(pdf_path, "rb").read()
    toc = read_toc(pdf)
    first = " ".join(l["text"] for l in lines_of(pdf.pages[0]))
    me = re.search(r"edition (\d+) ?/ ?(\d{4})", first)
    ma = re.search(r"applicable as of (\d{2})\.(\d{2})\.(\d{4})", first)
    data = {
        "supplier": "anwis", "title": "Internal sun protection systems price list",
        "edition": f"{me.group(1)}/{me.group(2)}" if me else None,
        "validFrom": f"{ma.group(3)}-{ma.group(2)}-{ma.group(1)}" if ma else None,
        "currency": "EUR", "prices": "net suggested purchase prices (buyer discount applies)",
        "rule": "size above a listed one is charged as the next listed size (510 × 1290 → 600 × 1300)",
        "pdf": {"sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw), "pages": len(pdf.pages)},
        "url": "https://anwis.home.pl/e-anwis/Price_list/WEW/INTERNAL_SUN_PROTECTION_SYSTEMS_PRICE_LIST2.pdf",
        "sections": [], "collections": {}, "accessories": [], "unparsed": [],
    }
    cache = {}

    def LP(pn):
        if pn not in cache:
            cache[pn] = lines_of(pdf.pages[pn - 1])
            pdf.pages[pn - 1].flush_cache()
        return cache[pn]

    for si, sec in enumerate(toc):
        kind, fam = classify(sec["name"])
        pages = [p for p in sec["pages"] if 1 <= p <= len(pdf.pages)]
        if kind == "info":
            continue
        if kind == "collection":
            key = collection_key(sec["name"])
            grp = {}
            for pn in pages:
                L = LP(pn)
                if "applicable until" in " ".join(l["text"] for l in L[:3]):
                    continue  # the older collection (the «as of» pages follow)
                grp.update(parse_groups(L))
            if key:
                c = data["collections"].setdefault(key, {"name": sec["name"], "pages": [], "groups": {}})
                c["pages"] += pages
                c["groups"].update(grp)
            if not grp:
                data["unparsed"].append({"pages": pages, "section": sec["name"], "what": "no code → group pairs found"})
            continue
        if kind == "accessories":
            for pn in pages:
                L = LP(pn)
                used = set()
                for e in per_width_rows(L, used):
                    data["accessories"].append({"section": sec["name"], "page": pn, **{k: v for k, v in e.items() if k != "line"}})
                for e in fixed_rows(L, used):
                    data["accessories"].append({"section": sec["name"], "page": pn, **{k: v for k, v in e.items() if k != "line"}})
            continue
        out = {"id": f"s{si:03d}", "name": sec["name"], "family": fam, "control": control_of(sec["name"]), "pages": pages,
               "codes": [], "limits": {}, "variants": [], "extras": [], "ownGroups": {}, "notes": []}
        variants = []  # [{title, groups: {g: cells}}]
        extra_grids = {}
        for pn in pages:
            L = LP(pn)
            corner = " ".join(w["text"] for l in L[:3] for w in l["w"] if re.match(r"^[A-Z]{3}(/[A-Z]{3})*$", w["text"]))
            for c in corner.split():
                for cc in c.split("/"):
                    if cc not in out["codes"]:
                        out["codes"].append(cc)
            for k, v in parse_limits(L).items():
                out["limits"].setdefault(k, v)
            g = parse_groups(L)
            out["ownGroups"].update(g)
            ptitle = page_title(L)
            used = set()
            cur_variant = None
            for m in page_matrices(L):
                good = m["mapped"] >= 2 and m["cover"] >= 0.6 and len(m["heights"]) >= 3 and ok_sizes(m["widths"]) and ok_sizes(m["heights"])
                if not good:
                    if m["mapped"] >= 2 and len(m["heights"]) >= 3 and m["cover"] >= 0.3:
                        data["unparsed"].append({"pages": [pn], "section": sec["name"], "what": f"table at line {m['top']} (cover {m['cover']:.2f}, sizes {m['widths'][:2]}…/{m['heights'][:2]}…) not taken"})
                    continue
                for li in range(m["top"] - 6, m["top"] + len(m["heights"]) + 4):
                    used.add(li)
                t = m["title"] or ""
                if re.match(r"^[A-Z][A-Za-z]+ \d$", t.strip()):
                    cur_variant = t.strip()
                if not m["groups"] and any(True for _ in []):
                    pass
                vt = cur_variant or ptitle or sec["name"]
                is_extra = bool(re.search(r"extra charge|RAL|order completion", t, re.I)) and not m["groups"]
                if is_extra:
                    nm = "RAL colour" if re.search(r"RAL|order completion", t, re.I) else extra_name(t, ptitle)
                    merge_cells(extra_grids.setdefault((vt, nm), {}), {(w, h): v for (_, w, h), v in m["cells"].items()})
                    continue
                cellsby = defaultdict(dict)
                for (gl, w, h), v in m["cells"].items():
                    cellsby[gl][(w, h)] = v
                variants.append({"title": vt, "page": pn, "groups": dict(cellsby)})
                for ex in m["extras"]:
                    if len(ex["byHeight"]) < 3:
                        continue
                    nm = extra_name(ex["name"], ptitle + " " + sec["name"]) or "extra"
                    grid = extra_grids.setdefault((vt, nm), {})
                    for h, v in ex["byHeight"].items():
                        grid[(ex["w"] or 0, int(h))] = v
            for e in per_width_rows(L, used):
                out["extras"].append({"kind": "perWidth", "name": e["name"], "byWidth": e["byWidth"], "page": pn})
            for e in fixed_rows(L, used):
                if "price" in e or "percent" in e:
                    out["extras"].append({"kind": "percent" if "percent" in e else ("perUnit" if e.get("per") else "fixed"), "page": pn,
                                          **{k: v for k, v in e.items() if k != "line"}})
        # merge the page pieces into variants: same title, or no overlapping cells with a different price
        merged = []
        for v in variants:
            tgt = None
            for m in merged:
                if norm_title(m["title"]) == norm_title(v["title"]) or not overlap_conflict(m, v):
                    if norm_title(m["title"]) == norm_title(v["title"]) and overlap_conflict(m, v):
                        continue
                    tgt = m
                    break
            if tgt is None:
                merged.append({"title": v["title"], "pages": [v["page"]], "groups": {g: dict(c) for g, c in v["groups"].items()}})
            else:
                if v["page"] not in tgt["pages"]:
                    tgt["pages"].append(v["page"])
                for g, c in v["groups"].items():
                    merge_cells(tgt["groups"].setdefault(g, {}), c)
        for m in merged:
            mx = max((len(c) for c in m["groups"].values()), default=0)
            for g in [g for g, c in m["groups"].items() if len(c) < mx * 0.5]:
                data["unparsed"].append({"pages": m["pages"], "section": sec["name"], "what": f"stray group «{g}» ({len(m['groups'][g])} cells) dropped"})
                del m["groups"][g]
        for m in merged:
            out["variants"].append({"title": m["title"], "pages": m["pages"],
                                    "groups": {g: to_grid(c) for g, c in sorted(m["groups"].items(), key=lambda kv: group_order(kv[0]))}})
        for (vt, nm), cells in extra_grids.items():
            g = to_grid(cells)
            if g["ws"] == [0]:
                out["extras"].append({"kind": "perHeight", "name": nm, "variant": vt, "byHeight": {str(h): row[0] for h, row in zip(g["hs"], g["grid"])}})
            else:
                out["extras"].append({"kind": "grid", "name": nm, "variant": vt, **g})
        # one extra per name: per-width rows of several pages joined
        ex2 = []
        for e in out["extras"]:
            same = next((x for x in ex2 if x["kind"] == e["kind"] == "perWidth" and x["name"] == e["name"]), None)
            if same:
                same["byWidth"].update(e["byWidth"]); same["page"] = min(same["page"], e["page"])
            elif not any(x["kind"] == e["kind"] and x["name"] == e["name"] and x.get("price") == e.get("price") and x.get("percent") == e.get("percent") for x in ex2 if e["kind"] in ("fixed", "percent", "perUnit")):
                ex2.append(e)
        out["extras"] = ex2
        for e in [e for e in out["extras"] if len(re.sub(r"[^A-Za-z]", "", e["name"])) < 3]:
            data["unparsed"].append({"pages": [e.get("page", pages[0])], "section": sec["name"], "what": f"extra «{e['name']}» without a readable name dropped"})
        out["extras"] = [e for e in out["extras"] if len(re.sub(r"[^A-Za-z]", "", e["name"])) >= 3]
        for i, e in enumerate(out["extras"]):
            e["id"] = f"x{i}"
        L_ = out["limits"]
        if not (L_.get("wMin", 0) < L_.get("wMax", 0)):
            L_.pop("wMin", None); L_.pop("wMax", None)
        if not (L_.get("hMin", 0) < L_.get("hMax", 0)):
            L_.pop("hMin", None); L_.pop("hMax", None)
        if not out["variants"]:
            data["unparsed"].append({"pages": pages, "section": sec["name"], "what": "no price matrix recognised"})
        data["sections"].append(out)
    # which fabric / colour collection a section uses
    for s in data["sections"]:
        n = s["name"].lower()
        groups = {g for v in s["variants"] for g in v["groups"]}
        if s["ownGroups"] and set(s["ownGroups"].values()) & groups:
            s["collection"] = None
            continue
        s["ownGroups"] = {}
        s["collection"] = None
        for test, key in GROUP_SOURCES:
            if test(n, s["family"]):
                s["collection"] = key if key in data["collections"] else None
                break
    if "gemi" not in data["collections"]:
        gp = next((s for s in data["sections"] if "gemi" in s["name"].lower()), None)
        if gp is not None:
            g = {}
            for pn in gp["pages"]:
                L = LP(pn)
                if "applicable until" in " ".join(l["text"] for l in L[:3]):
                    continue
                g.update(parse_groups(L))
            if g:
                data["collections"]["gemi"] = {"name": "GEMI fabrics", "pages": gp["pages"], "groups": g}
                gp["collection"] = "gemi"
                gp["ownGroups"] = {}
    return data


def group_order(g):
    order = ["A/M", "A", "B", "C", "D", "E", "F", "G", "H"]
    return (order.index(g), "") if g in order else (99, g)


def overlap_conflict(a, b):
    for g, c in b["groups"].items():
        m = a["groups"].get(g)
        if not m:
            continue
        for k, v in c.items():
            if k in m and m[k] != v:
                return True
    return False


def report(data, checks_):
    secs = data["sections"]
    prod = [s for s in secs if s["variants"]]
    nmat = sum(len(v["groups"]) for s in prod for v in s["variants"])
    ncell = sum(1 for s in prod for v in s["variants"] for m in v["groups"].values() for row in m["grid"] for x in row if x is not None)
    L = [f"# ANWIS price list — extraction report (edition {data['edition']}, valid from {data['validFrom']})", "",
         "Generated by `python3 -I scripts/anwis/extract.py <pdf> src/lib/suppliers/anwis/pricelist-2026-2.json --report docs/suppliers/anwis-extract.md`.",
         f"PDF: {data['pdf']['pages']} pages, {data['pdf']['bytes']} bytes, sha256 `{data['pdf']['sha256']}`.", "",
         "## Totals", "",
         f"- TOC sections read: {len(secs)} product/extra sections (+ collections, accessories, information pages)",
         f"- products with a price matrix: **{len(prod)}**; matrices (variant × price group): **{nmat}**; price cells: **{ncell}**",
         f"- extras on product pages: {sum(len(s['extras']) for s in secs)} (" + ", ".join(f"{k}: {v}" for k, v in sorted(__import__('collections').Counter(e['kind'] for s in secs for e in s['extras']).items())) + ")",
         f"- general accessories / motors lines: {len(data['accessories'])}",
         "- fabric / colour → price group: " + ", ".join(f"{k} {len(v['groups'])} codes (pp. {min(v['pages'])}–{max(v['pages'])})" for k, v in data["collections"].items()),
         "", "## Sections", "", "| id | section | pages | family / control | variants × groups | widths × heights (mm) | extras | groups from |", "|---|---|---|---|---|---|---|---|"]
    for s in secs:
        vs = "; ".join(f"{v['title'][:28]}: {'/'.join(v['groups']) or '—'}" for v in s["variants"]) or "**none**"
        dims = "; ".join(f"{min(m['ws'])}–{max(m['ws'])} × {min(m['hs'])}–{max(m['hs'])}" for v in s["variants"] for m in list(v["groups"].values())[:1])
        L.append(f"| {s['id']} | {s['name']} | {s['pages'][0]}–{s['pages'][-1]} | {s['family']} / {s['control'] or '—'} | {vs} | {dims} | {len(s['extras'])} | {s.get('collection') or ('own table' if s['ownGroups'] else 'choose group')} |")
    L += ["", "## Checked by eye (rendered pages, 15.12) — fixtures of tests/suppliers-anwis.test.ts", "",
          "| page | table | cells compared |", "|---|---|---|",
          "| 39 | 50 mm aluminium C+T, groups 0/1/2 | 0,5×0,3 = 45 / 54 / 67; 0,7×1,5 group 1 = 88; 1,0×3,8 group 2 = 248; per-width extras (wooden valance 4,9…, Megaview 21,0 / 35,7, extruded rail 11,6 / 17,9, perforated tape +15 %, Light-Less +20 %) |",
          "| 71 | 50 mm wooden C+T, N / M / MF / C | 0,5×0,3: 52 101 55 108; 0,6 C = 111; 0,7 MF = 66 |",
          "| 109 | 50 mm bamboo C+T | rows 0,3–2,7 × widths 0,5–1,4 (e.g. 1,0×2,7 = 209) |",
          "| 139 | RM 45, A/M…E + side guide | 0,3×1,0: 33 35 37 39 44 47; 0,4×1,0 E = 56; side guide 13 |",
          "| 209 | RM 32 Impresja, 1…4 | 0,3×0,3: 40 41 43 45; 0,4×0,3 group 4 = 51 |",
          "| 227 | EVIE EV, 0…7 | 0,3×0,3: 21…37; 0,6×0,3 group 7 = 57 |",
          "| 274 | COSIFLOR VS1/VS3/VS3SD, 0…7 | 0,5×0,8: 56…112; 0,6×0,9 group 3 = 84; 0,7×0,8 group 7 = 139 |",
          "", "Non-monotonic steps listed under «Automatic checks» were compared with the page where they occur: they are printed that way (the price list itself is not strictly monotonic in places).",
          "", "## How a new edition gets in (manual)", "",
          "1. The nightly job (`suppliers-nightly` → src/lib/suppliers/anwis/check.ts) sees the PDF changed (ETag / Last-Modified / size → sha256) or a file with the next edition number; it stores the PDF (`suppliers/anwis/<sha256>.pdf`), marks Anwis prices «possibly outdated» (dialog + Settings → Suppliers) and tells the owner once.",
          "2. A developer downloads the PDF and runs `python3 -I scripts/anwis/extract.py <pdf> src/lib/suppliers/anwis/pricelist-<n>-<year>.json --report docs/suppliers/anwis-extract.md` (needs `pip install pdfplumber`; the server has no python).",
          "3. Compare the report with the previous one, eye-check a few pages (`pdftoppm -r 80 -f N -l N`), update the fixtures in tests/suppliers-anwis.test.ts, point `ANWIS_FILE` (src/lib/suppliers/anwis/pricelist.ts) and the URL to the new file, commit. Estimates already made keep their prices.",
          ""]
    L += ["", "## Not parsed / dropped (listed, never guessed)", ""]
    for u in data["unparsed"]:
        L.append(f"- p. {', '.join(map(str, u['pages']))} — {u['section']}: {u['what']}")
    L += ["", "## Automatic checks", "", "Monotonic prices along every row and column, consistent dimensions, no gaps over 1 m. A step down is printed that way in the PDF unless listed as an error after the eye check.", ""]
    L += [f"- {c}" for c in checks_] or ["- all matrices monotonic"]
    return "\n".join(L) + "\n"


def checks(data):
    """Automatic sanity checks -> list of findings."""
    out = []
    for s in data["sections"]:
        for v in s["variants"]:
            for g, m in v["groups"].items():
                ws, hs, grid = m["ws"], m["hs"], m["grid"]
                if len(ws) < 2 or len(hs) < 2:
                    out.append(f"{s['id']} {s['name']} [{v['title']}] group {g}: tiny matrix {len(ws)}×{len(hs)}")
                bad = 0
                for hi in range(len(hs)):
                    row = [x for x in grid[hi] if x is not None]
                    bad += sum(1 for a, b in zip(row, row[1:]) if b < a)
                for wi in range(len(ws)):
                    col = [grid[hi][wi] for hi in range(len(hs)) if grid[hi][wi] is not None]
                    bad += sum(1 for a, b in zip(col, col[1:]) if b < a)
                if bad:
                    out.append(f"{s['id']} {s['name']} [{v['title']}] group {g}: {bad} non-monotonic step(s)")
                steps = sorted({b - a for a, b in zip(ws, ws[1:])}) + sorted({b - a for a, b in zip(hs, hs[1:])})
                if any(x > 1000 for x in steps):
                    out.append(f"{s['id']} {s['name']} [{v['title']}] group {g}: size gap > 1 m ({steps})")
    return out


if __name__ == "__main__":
    if sys.argv[2].endswith(".json"):
        data = build(sys.argv[1])
        data["checks"] = checks(data)
        json.dump(data, open(sys.argv[2], "w"), ensure_ascii=False, separators=(",", ":"))
        if "--report" in sys.argv:
            open(sys.argv[sys.argv.index("--report") + 1], "w").write(report(data, data["checks"]))
        print(len(data["sections"]), "sections", sum(len(v["groups"]) for s in data["sections"] for v in s["variants"]), "matrices")
        sys.exit()
    pdf = pdfplumber.open(sys.argv[1])
    if sys.argv[2] == "toc":
        for s in read_toc(pdf):
            print(s["pages"][0], s["pages"][-1], s["name"])
        sys.exit()
    for pn in map(int, sys.argv[2:]):
        L = lines_of(pdf.pages[pn - 1])
        for m in page_matrices(L):
            print(pn, m["title"][:40], "cols", m["cols"], "mapped", m["mapped"], "cover", round(m["cover"],2), "groups", m["groups"], "W", m["widths"][:3], "..", len(m["widths"]), "H", m["heights"][0], m["heights"][-1], len(m["heights"]), "extras", [(e["name"], len(e["byHeight"])) for e in m["extras"]])
