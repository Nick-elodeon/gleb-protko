// Claude montage sandbox (sandbox="allow-scripts", opaque origin, CSP connect-src 'none').
// Runs animation code written by Claude for one video. Talks to the editor only through postMessage.
(function () {
  'use strict';
  var tick = 0, W = 1080, H = 1920, FPS = 30, plan = null, words = [], comps = [], errors = [], t = 0, enabled = true, captionFont = 'sans-serif', editorCaptions = false;
  var stage = document.getElementById('stage');
  var root = ReactDOM.createRoot(stage);
  var send = function (m, transfer) { parent.postMessage(Object.assign({ source: 'montage-sandbox' }, m), '*', transfer || []); };

  // Remotion-compatible surface used by the owner's approved animations
  var Ctx = React.createContext({ frame: 0, fps: FPS, durationInFrames: 1, width: W, height: H });
  var useCurrentFrame = function () { return React.useContext(Ctx).frame; };
  var useVideoConfig = function () { var c = React.useContext(Ctx); return { fps: c.fps, durationInFrames: c.durationInFrames, width: c.width, height: c.height }; };
  function interpolate(x, inp, out, o) {
    o = o || {}; var i = 1; while (i < inp.length - 1 && x > inp[i]) i++;
    var a = inp[i - 1], b = inp[i], k = b === a ? 0 : (x - a) / (b - a);
    if (k < 0 && (o.extrapolateLeft || 'extend') === 'clamp') k = 0;
    if (k > 1 && (o.extrapolateRight || 'extend') === 'clamp') k = 1;
    if (o.easing) k = o.easing(Math.max(0, Math.min(1, k))) + (k < 0 ? k : k > 1 ? k - 1 : 0);
    return out[i - 1] + (out[i] - out[i - 1]) * k;
  }
  function bezier(x1, y1, x2, y2) {
    var cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    var sx = function (t) { return ((ax * t + bx) * t + cx) * t; }, sy = function (t) { return ((ay * t + by) * t + cy) * t; }, dx = function (t) { return (3 * ax * t + 2 * bx) * t + cx; };
    return function (x) { var t = x; for (var k = 0; k < 8; k++) { var e = sx(t) - x, d = dx(t); if (Math.abs(e) < 1e-5 || !d) break; t -= e / d; } return sy(Math.max(0, Math.min(1, t))); };
  }
  var Easing = { linear: function (t) { return t; }, quad: function (t) { return t * t; }, cubic: function (t) { return t * t * t; }, ease: bezier(.25, .1, .25, 1), bezier: bezier,
    in: function (f) { return f; }, out: function (f) { return function (t) { return 1 - f(1 - t); }; }, inOut: function (f) { return function (t) { return t < .5 ? f(2 * t) / 2 : 1 - f(2 * (1 - t)) / 2; }; },
    sin: function (t) { return 1 - Math.cos(t * Math.PI / 2); }, exp: function (t) { return t === 0 ? 0 : Math.pow(2, 10 * (t - 1)); },
    elastic: function (b) { b = b == null ? 1 : b; return function (t) { return 1 - Math.pow(Math.cos(t * Math.PI / 2), 3) * Math.cos(t * b * Math.PI); }; },
    back: function (s) { s = s == null ? 1.70158 : s; return function (t) { return t * t * ((s + 1) * t - s); }; } };
  function spring(o) {
    var c = o.config || {}, damping = c.damping == null ? 10 : c.damping, mass = c.mass || 1, stiffness = c.stiffness || 100, from = o.from || 0, to = o.to == null ? 1 : o.to, fps = o.fps || FPS;
    var f = o.frame - (o.delay || 0); if (f <= 0) return from; if (o.durationInFrames) f = f * (60 / o.durationInFrames) * (fps / 30) / 2;
    var x = 0, v = 0, dt = 1 / fps / 4; for (var k = 0; k < f * 4; k++) { var acc = (-stiffness * (x - 1) - damping * v) / mass; v += acc * dt; x += v * dt; }
    if (c.overshootClamping) x = Math.min(x, 1); return from + (to - from) * x;
  }
  var AbsoluteFill = function (p) { var s = Object.assign({ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }, p.style); var r = Object.assign({}, p); delete r.style; delete r.children; r.style = s; return React.createElement('div', r, p.children); };
  var mctx = document.createElement('canvas').getContext('2d');
  function measureText(o) {
    mctx.font = (o.fontWeight || 400) + ' ' + o.fontSize + 'px ' + o.fontFamily; var m = mctx.measureText(o.text);
    var ls = typeof o.letterSpacing === 'string' && /em$/.test(o.letterSpacing) ? parseFloat(o.letterSpacing) * o.fontSize : typeof o.letterSpacing === 'number' ? o.letterSpacing : 0;
    return { width: m.width + ls * o.text.length, height: o.fontSize };
  }
  var Boundary = (function () {
    function B(p) { React.Component.call(this, p); this.state = { e: null }; }
    B.prototype = Object.create(React.Component.prototype); B.prototype.constructor = B;
    B.getDerivedStateFromError = function (e) { return { e: e }; };
    B.prototype.componentDidCatch = function (e) { send({ type: 'runtime-error', name: this.props.name, error: String(e && e.message || e).slice(0, 300) }); };
    B.prototype.render = function () { return this.state.e ? null : this.props.children; };
    return B;
  })();

  function compile(a) {
    if (!a.js) return null;
    try { return new Function('React', 'useCurrentFrame', 'useVideoConfig', 'interpolate', 'spring', 'Easing', 'AbsoluteFill', 'measureText', '"use strict";\n' + a.js + '\n;return Component;')(React, useCurrentFrame, useVideoConfig, interpolate, spring, Easing, AbsoluteFill, measureText); }
    catch (e) { errors.push({ name: a.name, error: String(e && e.message || e).slice(0, 300) }); return null; }
  }
  var clean = function (w) { return w.replace(/[.,!?;:«»"()…—–-]+/g, ''); };
  // Accented capitals (Š Ž Ī Ā, Й Ё …) rise above the cap height: with a line height under ~1 the marks of one line run
  // into the line above. Plaques are written for any brand font, so stacked accented text gets a minimal leading here.
  var ACCENTED = /[ĀČĒĢĪĶĻŅŠŪŽÄÖÜÕÉÈÊËÁÀÂÍÌÎÓÒÔÚÙÛŻŹŚĆŃŁĘĄŘĚŮŤĎŇĽĹŔЁЙ]/;
  var leadCtx = document.createElement('canvas').getContext('2d');
  function inkOf(el, text) {
    var cs = getComputedStyle(el), fs = parseFloat(cs.fontSize), lh = parseFloat(cs.lineHeight) || fs * 1.2;
    leadCtx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + fs + 'px ' + cs.fontFamily;
    var m = leadCtx.measureText(text), base = (lh - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent;
    return { top: el.offsetTop + base - m.actualBoundingBoxAscent, bottom: el.offsetTop + base + m.actualBoundingBoxDescent, fs: fs };
  }
  function fixLeading() {
    // stacked one-line text blocks (a headline split into lines): measure where the ink of each line really is and,
    // where marks of a line reach into the line above, push it down by exactly the missing gap
    var parents = new Set();
    stage.querySelectorAll('[data-anim] *').forEach(function (el) { if (el.parentElement) parents.add(el.parentElement); });
    parents.forEach(function (par) {
      var lines = [].filter.call(par.children, function (el) {
        var own = ''; el.childNodes.forEach(function (c) { if (c.nodeType === 3) own += c.textContent; });
        return own.trim() && el.offsetHeight && el.offsetHeight < parseFloat(getComputedStyle(el).lineHeight || 0) * 1.5 + 2;
      });
      for (var i = 1; i < lines.length; i++) {
        var el = lines[i], cs = getComputedStyle(el), text = el.textContent.trim();
        if (cs.textTransform === 'uppercase') text = text.toUpperCase();
        if (!ACCENTED.test(text)) continue;
        var prev = lines[i - 1], ptext = prev.textContent.trim();
        if (getComputedStyle(prev).textTransform === 'uppercase') ptext = ptext.toUpperCase();
        var a = inkOf(prev, ptext), b = inkOf(el, text), gap = Math.max(a.fs, b.fs) * 0.15;
        var deficit = a.bottom + gap - b.top;
        if (deficit > 0.5) el.style.marginTop = (parseFloat(cs.marginTop) || 0) + Math.ceil(deficit) + 'px';
      }
    });
  }
  function App() {
    React.useLayoutEffect(fixLeading);
    React.useLayoutEffect(placeRing);
    if (!plan || !enabled) return null;
    var active = plan.animations.map(function (a, i) { return { a: a, i: i }; }).filter(function (x) { return !x.a.off && t >= x.a.startSec && t < x.a.endSec; });
    var hidden = active.some(function (x) { return x.a.fullscreen; }) || (plan.captions.hiddenRanges || []).some(function (r) { return t >= r.startSec && t < r.endSec; });
    var word = null; for (var k = 0; k < words.length; k++) { var w = words[k]; if (t >= w.s && t < w.e + 0.05 && !/^\[.*\]$/.test(w.w.trim())) { word = w; break; } }
    var accent = {}; (plan.captions.accentWords || []).forEach(function (x) { accent[x.toLowerCase()] = 1; });
    var layers = active.map(function (x) {
      var C = comps[x.i]; if (!C) return null; var a = x.a;
      var off = a.offset || { x: 0, y: 0 }, box = a.fullscreen ? { left: 0, top: 0, width: W, height: H } : { left: a.left + off.x * W, top: a.top + off.y * H, width: a.width, height: a.height };
      return React.createElement(Ctx.Provider, { key: x.i, value: { frame: Math.floor((t - a.startSec) * FPS), fps: FPS, durationInFrames: Math.max(1, Math.round((a.endSec - a.startSec) * FPS)), width: box.width, height: box.height } },
        React.createElement('div', { 'data-anim': a.name, className: a.font ? 'font-ovr' : undefined, style: Object.assign({ position: 'absolute', overflow: 'hidden' }, a.font ? { '--anim-font': '"' + a.font + '", sans-serif' } : null, box) }, React.createElement(Boundary, { name: a.name }, React.createElement(C, { item: { props: a.props, brand: brand } }))));
    });
    var cap = !editorCaptions && !hidden && word ? React.createElement('div', { className: 'cap', style: { top: plan.captions.top, fontSize: plan.captions.fontSize || 72, fontFamily: captionFont, color: accent[clean(word.w).toLowerCase()] ? (plan.accentColor || (brand.palette && brand.palette.accent) || '#FFFFFF') : '#fff' } }, plan.captions.uppercase ? clean(word.w).toUpperCase() : clean(word.w)) : null;
    return React.createElement(React.Fragment, null, layers, cap);
  }
  // the plaque picked in the editor: a ring outside the stage, so frame snapshots never contain it
  // the preview time the editor asked for last; busy jobs (measure, export frames) render other moments and come back here
  var liveT = 0;
  var selected = null, ring = document.createElement('div');
  ring.style.cssText = 'position:fixed;pointer-events:none;display:none;border:2px solid #4F7BFF;border-radius:6px;box-shadow:0 0 0 1px rgba(255,255,255,.75),0 0 0 4px rgba(79,123,255,.25);z-index:9';
  document.body.appendChild(ring);
  function placeRing() {
    var f = selected && enabled ? footprint(selected) : null;
    if (!f) { ring.style.display = 'none'; return; }
    var S = stage.getBoundingClientRect();
    ring.style.display = 'block'; ring.style.left = (S.left + f.x * S.width - 4) + 'px'; ring.style.top = (S.top + f.y * S.height - 4) + 'px';
    ring.style.width = (f.w * S.width + 8) + 'px'; ring.style.height = (f.h * S.height + 8) + 'px';
  }
  function fit() { var s = Math.min(innerWidth / W, innerHeight / H); stage.style.width = W + 'px'; stage.style.height = H + 'px'; stage.style.transform = 'scale(' + s + ')'; }
  function render() { root.render(React.createElement(App)); }

  // Text checks inside each layer (overflow of its box or its own plaque, too small text). Entrance motion is ignored by the caller (settled samples only).
  function measure(name) {
    var layer = stage.querySelector('[data-anim="' + CSS.escape(name) + '"]'); if (!layer) return [];
    var out = {}, walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT), n;
    while ((n = walker.nextNode())) {
      var txt = n.textContent.trim(); if (!txt) continue;
      var el = n.parentElement, cs = getComputedStyle(el); if (+cs.opacity === 0 || cs.visibility === 'hidden') continue;
      var range = document.createRange(); range.selectNodeContents(n); var R = range.getBoundingClientRect(); if (!R.width) continue;
      var clip = null;
      for (var e = el; e && e !== layer.parentElement; e = e.parentElement) {
        var s = getComputedStyle(e); if (e !== layer && s.overflow === 'visible') continue;
        var C = e.getBoundingClientRect();
        var vis = Math.max(0, Math.min(R.right, C.right) - Math.max(R.left, C.left)) * Math.max(0, Math.min(R.bottom, C.bottom) - Math.max(R.top, C.top)) / (R.width * R.height);
        if (vis < 0.3 && e !== layer) { clip = 'masked'; break; }
        var vt = Math.max(2, R.height * 0.18);
        if (R.left < C.left - 2 || R.right > C.right + 2 || R.top < C.top - vt || R.bottom > C.bottom + vt) { clip = e === layer ? 'слоя' : 'своей плашки'; break; }
      }
      if (clip === 'masked') continue;
      if (clip) out['текст «' + txt.slice(0, 30) + '» вылезает за край ' + clip] = 1;
      if (parseFloat(cs.fontSize) < 34 && txt.length > 2) out['мелкий текст «' + txt.slice(0, 30) + '» ' + Math.round(parseFloat(cs.fontSize)) + 'px'] = 1;
    }
    return Object.keys(out);
  }

  // SA (owner 03.12): the text of EVERY animation, full-screen inserts too, stays inside the social-network safe zones (frame fractions in z)
  function safeText(name, z) {
    var layer = stage.querySelector('[data-anim="' + CSS.escape(name) + '"]'); if (!layer) return [];
    var S = stage.getBoundingClientRect(), out = {}, walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT), n;
    while ((n = walker.nextNode())) {
      var txt = n.textContent.trim(); if (!txt) continue;
      var cs = getComputedStyle(n.parentElement); if (+cs.opacity === 0 || cs.visibility === 'hidden') continue;
      var range = document.createRange(); range.selectNodeContents(n); var R = range.getBoundingClientRect(); if (!R.width) continue;
      var x0 = (R.left - S.left) / S.width, x1 = (R.right - S.left) / S.width, y0 = (R.top - S.top) / S.height, y1 = (R.bottom - S.top) / S.height, e = 0.004;
      var right = 1 - (y1 > z.rightFrom ? z.right : z.side);
      if (x0 < z.side - e || x1 > right + e || y0 < z.top - e || y1 > 1 - z.bottom + e) out['текст «' + txt.slice(0, 30) + '» вне safe zone соцсетей — перенеси его внутрь'] = 1;
    }
    return Object.keys(out);
  }

  // Visible footprint of one layer in frame fractions: text, filled/bordered/shadowed boxes, images, svg (clipped to the layer).
  var paintRe = /rgba?\((?:\s*\d+\s*,){3}\s*0\s*\)|transparent/;
  function footprint(name) {
    var layer = stage.querySelector('[data-anim="' + CSS.escape(name) + '"]'); if (!layer) return null;
    var S = stage.getBoundingClientRect(), L = layer.getBoundingClientRect(), u = null;
    var add = function (r) {
      var x0 = Math.max(r.left, L.left), y0 = Math.max(r.top, L.top), x1 = Math.min(r.right, L.right), y1 = Math.min(r.bottom, L.bottom);
      if (x1 - x0 < 1 || y1 - y0 < 1) return;
      u = u ? { l: Math.min(u.l, x0), t: Math.min(u.t, y0), r: Math.max(u.r, x1), b: Math.max(u.b, y1) } : { l: x0, t: y0, r: x1, b: y1 };
    };
    var opaque = function (el) { for (var e = el; e && e !== layer.parentElement; e = e.parentElement) { var c = getComputedStyle(e); if (+c.opacity < 0.05 || c.visibility === 'hidden' || c.display === 'none') return false; } return true; };
    layer.querySelectorAll('*').forEach(function (el) {
      var cs = getComputedStyle(el), tag = el.tagName.toLowerCase();
      var painted = tag === 'img' || tag === 'svg' || tag === 'canvas' || tag === 'video' || !paintRe.test(cs.backgroundColor) || cs.backgroundImage !== 'none' || cs.boxShadow !== 'none' ||
        ['Top', 'Right', 'Bottom', 'Left'].some(function (k) { return parseFloat(cs['border' + k + 'Width']) > 0 && cs['border' + k + 'Style'] !== 'none' && !paintRe.test(cs['border' + k + 'Color']); });
      if (painted && opaque(el)) add(el.getBoundingClientRect());
    });
    var walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT), n;
    while ((n = walker.nextNode())) { if (!n.textContent.trim() || !opaque(n.parentElement)) continue; var range = document.createRange(); range.selectNodeContents(n); add(range.getBoundingClientRect()); }
    if (!u) return null;
    return { x: (u.l - S.left) / S.width, y: (u.t - S.top) / S.height, w: (u.r - u.l) / S.width, h: (u.b - u.t) / S.height };
  }

  // Font files handed over by the editor (brand uploads, fonts the owner picked): registered here and kept as
  // @font-face data URLs, because a frame snapshot (SVG image) cannot load anything from the network.
  var faceCss = '';
  function b64(buf) { var s = '', u = new Uint8Array(buf), k = 0x8000; for (var i = 0; i < u.length; i += k) s += String.fromCharCode.apply(null, u.subarray(i, i + k)); return btoa(s); }
  function addFaces(list) {
    return Promise.all(list.map(function (f) {
      var key = f.family + '|' + (f.weight || '') + '|' + (f.unicodeRange || ''); if (brandFaces[key]) return null; brandFaces[key] = 1;
      var desc = { weight: f.weight || '100 900' }; if (f.unicodeRange) desc.unicodeRange = f.unicodeRange;
      faceCss += '@font-face{font-family:"' + f.family + '";src:url(data:application/octet-stream;base64,' + b64(f.data) + ');font-weight:' + desc.weight + (f.unicodeRange ? ';unicode-range:' + f.unicodeRange : '') + '}';
      try { var face = new FontFace(f.family, f.data, desc); document.fonts.add(face); return face.load().catch(function () {}); } catch (e) { return null; }
    }));
  }
  // One frame of the animation layer as a bitmap (for the MP4 export): the stage serialised into an SVG image.
  var overlayCss = '.font-ovr,.font-ovr *{font-family:var(--anim-font)!important}';
  function snapshot() {
    if (!stage.querySelector('[data-anim]')) return Promise.resolve(null);
    var clone = stage.cloneNode(true); clone.removeAttribute('id'); clone.setAttribute('style', 'position:absolute;left:0;top:0;width:' + W + 'px;height:' + H + 'px');
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '"><foreignObject x="0" y="0" width="' + W + '" height="' + H + '"><div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;width:' + W + 'px;height:' + H + 'px;overflow:hidden"><style>' + faceCss + overlayCss + '</style>' + new XMLSerializer().serializeToString(clone) + '</div></foreignObject></svg>';
    var img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    return img.decode().then(function () { var c = new OffscreenCanvas(W, H); c.getContext('2d').drawImage(img, 0, 0, W, H); return createImageBitmap(c); });
  }


  // Load every font family the animations actually use (Google Fonts by name; unknown names are harmless)
  var brand = { name: '', palette: {}, fonts: { heading: 'sans-serif', body: 'sans-serif' }, logo: null, logoAspect: null };
  var askedFonts = {}, linkLoads = [], usedFaces = {}, brandFaces = {};
  function ensureFonts() {
    stage.querySelectorAll('*').forEach(function (el) {
      var cs = getComputedStyle(el), f = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
      if (!f || /^u-[a-z0-9]{8,40}$/i.test(f) || /^(sans-serif|serif|monospace|system-ui|inherit|Times New Roman|Times|Arial|Helvetica)$/i.test(f)) return;
      // Google splits fonts by script (latin / cyrillic …): load the face for the very text shown, not just a latin probe
      var face = cs.fontWeight + ' 40px "' + f + '"', txt = (el.textContent || '').slice(0, 200);
      usedFaces[face] = (usedFaces[face] || '') + txt;
      // a font the owner picked for a plaque is a bundled brand font: its files come from the editor ('faces'), never from the network
      if (el.closest('.font-ovr')) return;
      if (askedFonts[f]) return; askedFonts[f] = 1;
      var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://fonts.googleapis.com/css2?family=' + encodeURIComponent(f) + ':wght@400;500;600;700;800;900&display=block';
      linkLoads.push(new Promise(function (ok) { l.onload = ok; l.onerror = ok; }));
      document.head.appendChild(l);
    });
  }
  function settleFonts() {
    var cap = new Promise(function (ok) { setTimeout(ok, 6000); });
    var all = Promise.all(linkLoads).then(function () { return Promise.all(Object.keys(usedFaces).map(function (f) { return document.fonts.load(f, usedFaces[f].slice(0, 400) || 'BESbswy').catch(function () {}); })); }).then(function () { return document.fonts.ready; });
    return Promise.race([all, cap]);
  }

  addEventListener('message', function (ev) {
    if (ev.source !== parent) return;
    var m = ev.data || {};
    if (m.type === 'load') {
      W = m.video.width; H = m.video.height; FPS = m.video.fps; plan = m.plan; words = m.words || []; errors = [];
      captionFont = m.captionFont || 'sans-serif'; editorCaptions = !!m.editorCaptions;
      // the brand kit (colours by role, fonts, logo as a data URI): every animation reads item.brand
      brand = m.brand || brand;
      (m.fontsCss || []).forEach(function (href) { if (/^https:\/\/fonts\.googleapis\.com\//.test(href) && !document.querySelector('link[href="' + href + '"]')) { var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l); } });
      comps = plan.animations.map(compile); fit(); t = liveT = m.t || 0;
      // the brand's uploaded font files (bytes from the editor), registered under the family Claude's code names
      addFaces(m.fontFaces || []).then(function () { render(); send({ type: 'loaded', errors: errors }); });
    } else if (m.type === 'time') { t = liveT = m.t; render(); }
    // timing and edited props from the editor (drag, inspector, undo): [{name, start, end, props}]; animations not listed are switched off
    else if (m.type === 'retime' && plan) {
      var map = {}; (m.timing || []).forEach(function (x) { map[x.name] = x; });
      plan.animations.forEach(function (a) { var x = map[a.name]; a.off = !x; if (x) { a.startSec = x.start; a.endSec = x.end; if (x.props) a.props = x.props; a.font = x.font || null; a.offset = x.offset || null; } });
      render();
    }
    else if (m.type === 'enabled') { enabled = !!m.on; render(); }
    else if (m.type === 'families') {
      var fams = {}; Object.keys(askedFonts).forEach(function (f) { fams[f] = 1; }); (plan ? plan.animations : []).forEach(function (x) { if (x.font) fams[x.font] = 1; });
      send({ type: 'families', list: Object.keys(fams).filter(function (f) { return !/^u-/.test(f); }) });
    }
    else if (m.type === 'select') { selected = m.name || null; placeRing(); }
    // click in the preview: the top-most visible plaque under the point (x, y in 0..1 of the frame)
    else if (m.type === 'hit') {
      var found = null, list = stage.querySelectorAll('[data-anim]');
      for (var i = list.length - 1; i >= 0 && !found; i--) {
        var nm = list[i].getAttribute('data-anim'), f = footprint(nm), pad = 0.015;
        if (f && m.x >= f.x - pad && m.x <= f.x + f.w + pad && m.y >= f.y - pad && m.y <= f.y + f.h + pad) found = nm;
      }
      send({ type: 'hit', id: m.id, name: found });
    }
    // double click in the preview: which text of which plaque is there, and which prop it shows
    else if (m.type === 'textAt') {
      var S = stage.getBoundingClientRect(), px = S.left + m.x * S.width, py = S.top + m.y * S.height, out = null;
      var layers = stage.querySelectorAll('[data-anim]');
      for (var li = layers.length - 1; li >= 0 && !out; li--) {
        var ly = layers[li], an = ly.getAttribute('data-anim'), anim = plan && plan.animations.filter(function (q) { return q.name === an; })[0];
        if (!anim) continue;
        var tw = document.createTreeWalker(ly, NodeFilter.SHOW_TEXT), tn, best = null, bestD = 1e9;
        while ((tn = tw.nextNode())) {
          if (!tn.textContent.trim()) continue;
          var rg = document.createRange(); rg.selectNodeContents(tn); var R = rg.getBoundingClientRect(); if (!R.width) continue;
          var dx = px < R.left ? R.left - px : px > R.right ? px - R.right : 0, dy = py < R.top ? R.top - py : py > R.bottom ? py - R.bottom : 0, d = dx + dy;
          // "NO 20 m²" is three text nodes in one line: on a tie the one whose own glyphs are under the pointer wins
          if (d < bestD || (d === bestD && best && R.width < best.rect.width)) { bestD = d; best = { node: tn, rect: R }; }
        }
        if (!best || bestD > S.height * 0.04) continue;
        var norm = function (v) { return String(v).replace(/\s+/g, ' ').trim().toLowerCase(); };
        // one text node often carries several props (`${pre} ${n} ${post}` -> "NO 20 m²"): find the character under
        // the pointer and the prop whose value sits around it, and edit just that part
        var raw = best.node.textContent, low = raw.toLowerCase(), ci = -1, props0 = anim.props || {};
        for (var c = 0; c < raw.length; c++) {
          var cr = document.createRange(); cr.setStart(best.node, c); cr.setEnd(best.node, c + 1); var CR = cr.getBoundingClientRect();
          if (CR.width && px >= CR.left - 1 && px <= CR.right + 1 && py >= CR.top - 2 && py <= CR.bottom + 2) { ci = c; break; }
        }
        if (ci >= 0) {
          var pick = null;
          Object.keys(props0).forEach(function (k) {
            var v = props0[k]; if (typeof v !== 'string' && typeof v !== 'number') return;
            var sv = String(v).trim().toLowerCase(); if (!sv) return;
            for (var from = 0, pos; (pos = low.indexOf(sv, from)) >= 0; from = pos + 1)
              if (ci >= pos && ci < pos + sv.length && (!pick || sv.length < pick.len)) pick = { key: k, pos: pos, len: sv.length };
          });
          if (pick) {
            var pr = document.createRange(); pr.setStart(best.node, pick.pos); pr.setEnd(best.node, pick.pos + pick.len); var PR = pr.getBoundingClientRect(), pcs = getComputedStyle(best.node.parentElement);
            out = { name: an, key: pick.key, x: (PR.left - S.left) / S.width, y: (PR.top - S.top) / S.height, w: PR.width / S.width, h: PR.height / S.height, fs: parseFloat(pcs.fontSize) / H, align: 'center' };
            continue;
          }
        }
        var txt = norm(best.node.parentElement.textContent), own = norm(best.node.textContent), key = null, props = anim.props || {};
        Object.keys(props).forEach(function (k) { var v = props[k]; if (key || (typeof v !== 'string' && typeof v !== 'number')) return; var nv = norm(v); if (nv && (nv === own || nv === txt)) key = k; });
        if (!key) Object.keys(props).forEach(function (k) { var v = props[k]; if (key || typeof v !== 'string') return; var nv = norm(v); if (nv && nv.length > 1 && (own.indexOf(nv) >= 0 || nv.indexOf(own) >= 0)) key = k; });
        if (!key) continue;
        var el = best.node.parentElement, E = best.rect, cs = getComputedStyle(el);
        out = { name: an, key: key, x: (E.left - S.left) / S.width, y: (E.top - S.top) / S.height, w: E.width / S.width, h: E.height / S.height, fs: parseFloat(cs.fontSize) / H, align: cs.textAlign };
      }
      send({ type: 'textAt', id: m.id, hit: out });
    }
    else if (m.type === 'faces') { addFaces(m.fontFaces || []).then(function () { render(); send({ type: 'faces-ready', id: m.id }); }); }
    else if (m.type === 'frame' && plan) {
      // export: the layer at source time m.t, shown or not in the preview; the preview time is restored by the editor afterwards
      var was = enabled; enabled = true; t = m.t; ReactDOM.flushSync(render); enabled = was;
      snapshot().then(function (bmp) { send({ type: 'frame', id: m.id, bitmap: bmp }, bmp ? [bmp] : undefined); }, function (e) { send({ type: 'frame', id: m.id, bitmap: null, error: String(e && e.message || e) }); });
    }
    else if (m.type === 'measure') {
      // m.samples: [{name, t}] — render each moment synchronously and read its text boxes
      var res = {}, samples = m.samples || [];
      // pass 1: render every sample so all fonts get requested; then wait for them before measuring
      var warm = function () { samples.forEach(function (s) { t = s.t; ReactDOM.flushSync(render); void stage.offsetHeight; ensureFonts(); }); };
      warm();
      settleFonts().then(function () { warm(); return settleFonts(); }).then(function () { return new Promise(function (ok) { requestAnimationFrame(function () { requestAnimationFrame(ok); }); }); }).then(function () {
        var boxes = {};
        samples.forEach(function (s) {
          t = s.t; ReactDOM.flushSync(render);
          if (!s.boxOnly) measure(s.name).forEach(function (p) { (res[s.name] = res[s.name] || {})[p] = 1; });
          if (!s.boxOnly && m.safe) safeText(s.name, m.safe).forEach(function (p) { (res[s.name] = res[s.name] || {})[p] = 1; });
          var f = footprint(s.name), b = boxes[s.name];
          if (f) boxes[s.name] = b ? { x: Math.min(b.x, f.x), y: Math.min(b.y, f.y), w: Math.max(b.x + b.w, f.x + f.w) - Math.min(b.x, f.x), h: Math.max(b.y + b.h, f.y + f.h) - Math.min(b.y, f.y) } : f;
        });
        t = liveT; render();
        send({ type: 'measured', id: m.id, boxes: boxes, issues: Object.keys(res).map(function (k) { return { name: k, problems: Object.keys(res[k]) }; }) });
      });
    }
  });
  addEventListener('resize', function () { fit(); placeRing(); });
  fit(); send({ type: 'ready' });
})();
