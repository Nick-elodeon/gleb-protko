#!/usr/bin/env python3
"""Build src/lib/estimates/seed-catalog.json from the office data (run by hand; output is committed).
  python3 -I scripts/estimates/build-catalog.py /home/claude/gp/office/smety/dump /home/claude/gp/office/pricelist/tkalns-2022.json out.json
Fabrics / tapes / extra services: names and the most frequent sale price over the ~300 real estimates of Tame.xlsx (sheets 002+).
Tkalns: purchase prices (EUR ex VAT -> cost cents incl. 21% VAT is NOT applied: stored as ex-VAT cost, data.vat='ex').
"""
import glob, json, re, sys, collections

dump, tk, out = sys.argv[1:4]
fab = collections.defaultdict(collections.Counter); tape = collections.defaultdict(collections.Counter); extra = collections.defaultdict(collections.Counter)
extra_unit = collections.defaultdict(collections.Counter); fab_rows = collections.Counter()
SKIP = {'Audums','Darbs','Lenta','Furnitūra','Nosaukums','Papildus pakalpojumi:','Summa, eiro','Iepirkuma cena, eiro)','Название','Ткань','Работа','Лента','Фурнитура'}
def num(s):
    try: return float(s)
    except: return None
for f in sorted(glob.glob(dump + '/[0-9][0-9][0-9]_*.tsv'))[2:]:
    cells = {}
    for line in open(f, encoding='utf8'):
        if line.startswith('#'): continue
        p = line.rstrip('\n').split('\t')
        if len(p) >= 2: cells[p[0]] = (p[1], p[2] if len(p) > 2 else '')
    for c, (v, _) in cells.items():
        m = re.match(r'F(\d+)$', c)
        if not m: continue
        r = int(m.group(1)); g = re.sub(r'\s+', ' ', cells.get(f'G{r}', ('', ''))[0]).strip(); i = num(cells.get(f'I{r}', ('', ''))[0])
        hf = cells.get(f'H{r}', ('', ''))[1]
        if r > 75 and v in SKIP: continue
        if v == 'Audums' and g and i and g.lower() not in ('klienta', 'klienta audums', '-'):
            fab[g][i] += 1
        elif v == 'Lenta' and g and i:
            tape[g.strip(' ,')][i] += 1
        elif v not in SKIP and v.strip() and i and i > 0 and r < 400:
            n = re.sub(r'\s+', ' ', v).strip(' :')
            if re.search(r'[А-Яа-я]', n): continue
            extra[n][i] += 1
            extra_unit[n]['m' if re.search(r'\*|D\d', hf) else 'gab.'] += 1

def kind_of(name):
    n = name.lower()
    if re.search(r'tull|tul\b|yildiz|vual|voal|woal|goksu|sade|keep|batist|organza', n): return 'tulle'
    if re.search(r'\bbo\b|blek|black|dim ?out|blackout|elara|angelo', n): return 'blackout'
    if re.match(r'mv\b|mv ', n) or 'samt' in n or 'velvet' in n: return 'curtain'
    return 'curtain'

items = []
def add(kind, code, name, unit, price, cost=None, data=None, sort=0):
    items.append({'kind': kind, 'code': f'{kind}:{code.lower()}', 'name': name, 'unit': unit, 'price': price, 'cost': cost, 'data': data or {}, 'sort': sort})

# fabrics used at least twice (or once with a code-like name) — modal price; ties → the higher count / later
for name, cn in sorted(fab.items(), key=lambda kv: -sum(kv[1].values())):
    n = sum(cn.values())
    if n < 2: continue
    price = cn.most_common(1)[0][0]
    add('fabric', name, name, 'm', round(price * 100), None, {'blockKind': kind_of(name), 'uses': n, 'prices': sorted({round(p, 2) for p in cn})[:6]}, -n)
for name, cn in sorted(tape.items(), key=lambda kv: -sum(kv[1].values())):
    n = sum(cn.values())
    if n < 2: continue
    add('tape', name, name, 'm', round(cn.most_common(1)[0][0] * 100), None, {'uses': n}, -n)
RAIL = re.compile(r'^(sliede|sliedes|karnīze|karnīzes|stang|profil)', re.I)
for name, cn in sorted(extra.items(), key=lambda kv: -sum(kv[1].values())):
    n = sum(cn.values())
    if n < 3: continue
    unit = extra_unit[name].most_common(1)[0][0]
    rail = bool(RAIL.match(name))
    k = 'rail' if rail else ('blind' if re.search(r'žalūzij|rullo|plis|roman|romie', name, re.I) else 'service')
    add(k, name, name, 'm' if rail else unit, round(cn.most_common(1)[0][0] * 100), None, {'uses': n, 'prices': sorted({round(p, 2) for p in cn})[:6]}, -n)

t = json.load(open(tk, encoding='utf8'))
for i, p in enumerate(t['products']):
    price = p.get('price_eur_ex_vat')
    if price is None: continue
    code = f"{p['section'][:40]}|{p['article']}|{p.get('colour_variant') or ''}"
    add('tkalns', code, f"{p['article']} — {p['description']}"[:200], p.get('unit') or 'gab', None, round(price * 100),
        {'section': p['section'], 'article': p['article'], 'variant': p.get('colour_variant'), 'costColoured': round(p['price_coloured_eur_ex_vat'] * 100) if p.get('price_coloured_eur_ex_vat') else None,
         'lengthMin': p.get('length_min_cm'), 'lengthMax': p.get('length_max_cm'), 'vat': 'ex', 'source': 'Tkalns 01.08.2022', 'uncertain': p.get('uncertain')}, i)
for j, m in enumerate(t['matrices']):
    if 'cells' not in m: continue  # the third table is cut off in the photo (see tkalns-2022.json note)
    add('roman_mech', f"{m['section'][:40]}|{m['title']}", f"{m['title']}", 'gab', None, None,
        {'section': m['section'], 'ribType': m.get('rib_type'), 'vat': 'ex', 'source': 'Tkalns 01.08.2022',
         'cells': [{'height': c.get('height_band_cm'), 'width': c.get('width_cm'), 'ribs': c.get('ribs'), 'cost': round(c['price_eur_ex_vat'] * 100) if c.get('price_eur_ex_vat') else None} for c in m['cells']]}, j)
seen = set(); uniq = []
for it in items:
    if it['code'] in seen: continue
    seen.add(it['code']); uniq.append(it)
json.dump({'version': 'sheets+tkalns-2026-12-08', 'items': uniq}, open(out, 'w', encoding='utf8'), ensure_ascii=False, indent=0)
print(collections.Counter(i['kind'] for i in uniq))
