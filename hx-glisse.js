/* hx-glisse.js — 严格对照 MIT 开源项目 0kzh/glisse (refraction.ts + lens.ts + optics.ts)
 * 1. rimMap()：1:1 复刻 iOS 26.1 实测 1.22px 非均匀镜面高光唇边（左上主光 + 右下反射 + 对角柔和淡出 + 0.5px 细边）；
 * 2. buildBezelDisplacement()：按 optics.ts 官方 Snell 倒角公式 bend * (1 - sqrt((2 - x) * x)) 生成位移贴图，
 *    喂给 SVG <feDisplacementMap> + RGB 三通道色散，让 Chromium / Orca / 手机端真正出现边缘液态折射弯折；
 * 3. 自动监听 ResizeObserver 与主题切换（data-theme / data-hx-mode / html.light），极简档 (hx-lite) 自动跳过重绘。 */

(function (root) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var RIM_WIDTH = 1.22;
  var EDGE_WIDTH = 0.5;
  var rimCache = new Map();
  var filterCache = new Map();
  var svgDefs = null;
  var paletteCtx = null;
  var ro = null;
  var tracked = new Set();
  var rafId = 0;

  var clamp = function (v, lo, hi) { return Math.min(hi, Math.max(lo, v)); };
  var refractsBackdrop = function () { return /Chrom(?:e|ium)\//.test(navigator.userAgent); };

  function ensureDefs() {
    if (svgDefs && svgDefs.isConnected) return svgDefs;
    var s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('width', '0');
    s.setAttribute('height', '0');
    s.setAttribute('aria-hidden', 'true');
    s.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none;overflow:hidden';
    svgDefs = document.createElementNS(SVG_NS, 'defs');
    s.appendChild(svgDefs);
    document.body.appendChild(s);
    return svgDefs;
  }

  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) el.setAttribute(k, String(attrs[k]));
    return el;
  }

  /* 精确圆角矩形有向距离与外法线（对应 0kzh/glisse lens.ts edgeOf） */
  function edgeOf(x, y, hw, hh, r, out) {
    var qx = Math.abs(x) - (hw - r);
    var qy = Math.abs(y) - (hh - r);
    var ox = Math.max(qx, 0);
    var oy = Math.max(qy, 0);
    if (ox > 0 || oy > 0) {
      var len = Math.hypot(ox, oy);
      out.distance = len - r;
      out.x = ox / len;
      out.y = oy / len;
    } else if (qx > qy) {
      out.distance = qx - r;
      out.x = 1;
      out.y = 0;
    } else {
      out.distance = qy - r;
      out.x = 0;
      out.y = 1;
    }
  }

  function parseColour(cssColor) {
    if (!paletteCtx) {
      var c = document.createElement('canvas');
      c.width = c.height = 1;
      paletteCtx = c.getContext('2d');
    }
    paletteCtx.fillStyle = '#0000';
    paletteCtx.fillStyle = cssColor || 'transparent';
    var v = String(paletteCtx.fillStyle);
    if (v.charAt(0) === '#') {
      return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16), 1];
    }
    var m = v.match(/[\d.]+/g) || [0, 0, 0, 0];
    return [Number(m[0] || 0), Number(m[1] || 0), Number(m[2] || 0), m[3] != null ? Number(m[3]) : 1];
  }

  /* 1:1 复刻 0kzh/glisse refraction.ts rimMap()：iOS 26.1 实测 1.22px 镜面高光唇边 */
  function rimPicture(width, height, radius, shine, edge, density) {
    var rw = Math.max(4, Math.round(width));
    var rh = Math.max(4, Math.round(height));
    var rr = Math.round(clamp(radius, 0, Math.min(rw, rh) / 2));
    var key = [rw, rh, rr, shine.toFixed(2), edge.join(','), density].join('|');
    if (rimCache.has(key)) return rimCache.get(key);

    var cols = Math.max(1, Math.round(rw * density));
    var rows = Math.max(1, Math.round(rh * density));
    var c = document.createElement('canvas');
    c.width = cols;
    c.height = rows;
    var ctx = c.getContext('2d');
    if (!ctx) return '';
    var img = ctx.createImageData(cols, rows);
    var data = img.data;
    var hw = rw / 2, hh = rh / 2;
    var half = 0.5 / density;
    var band = 2 * RIM_WIDTH + 2 / density;
    var at = { distance: 0, x: 0, y: 0 };

    for (var row = 0; row < rows; row++) {
      var y = ((row + 0.5) / rows) * rh - hh;
      var down = hh - Math.abs(y);
      var inner = down > band ? hw - Math.max(band, down < rr ? rr : 0) : 0;
      var from = inner > 0 ? Math.ceil(((hw - inner) / rw) * cols) : cols;
      var to = cols - from;
      for (var col = 0; col < cols; col++) {
        if (col === from && to > from) col = to;
        var x = ((col + 0.5) / cols) * rw - hw;
        edgeOf(x, y, hw, hh, rr, at);
        var depth = -at.distance;
        if (depth < -half || depth > 2 * RIM_WIDTH) continue;
        var nx = Math.sign(x) * at.x;
        var ny = Math.sign(y) * at.y;
        var facing = Math.abs(nx + ny);
        var along = Math.max(0, depth) / (RIM_WIDTH * Math.sqrt(Math.max(1, facing)));
        var cover = clamp((depth + half) * density, 0, 1);
        var lined = clamp((Math.min(EDGE_WIDTH, depth + half) - Math.max(0, depth - half)) * density, 0, 1);
        var light = along < 1 ? shine * Math.pow(Math.min(1, facing), 1.5) * (1 - Math.pow(along, 1.5)) * cover : 0;
        var line = edge[3] * lined * (1 - light);
        var alpha = light + line;
        if (alpha <= 0) continue;
        var idx = (row * cols + col) * 4;
        for (var ch = 0; ch < 3; ch++) data[idx + ch] = Math.round((255 * light + edge[ch] * line) / alpha);
        data[idx + 3] = Math.round(255 * alpha);
      }
    }
    ctx.putImageData(img, 0, 0);
    var url = c.toDataURL('image/png');
    if (rimCache.size > 96) rimCache.delete(rimCache.keys().next().value);
    rimCache.set(key, url);
    return url;
  }

  /* 1:1 复刻 0kzh/glisse optics.ts 倒角弯曲公式：bend * (1 - sqrt((2 - x) * x)) */
  function buildBezelFilter(width, height, radius, bendScale, dispersion) {
    var rw = Math.max(16, Math.round(width / 2) * 2);
    var rh = Math.max(16, Math.round(height / 2) * 2);
    var rr = Math.round(clamp(radius, 0, Math.min(rw, rh) / 2));
    var depth = Math.min(36, Math.max(8, Math.round(Math.min(rw, rh) * 0.3)));
    var key = [rw, rh, rr, depth, bendScale, dispersion].join('_');
    if (filterCache.has(key)) return filterCache.get(key);

    var w = Math.min(rw, 160);
    var h = Math.min(rh, 120);
    var scaleX = w / rw;
    var scaleY = h / rh;
    var rScaled = rr * Math.min(scaleX, scaleY);
    var bevelScaled = depth * Math.min(scaleX, scaleY);

    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    var ctx = c.getContext('2d');
    var img = ctx.createImageData(w, h);
    var d = img.data;
    var hw = w / 2, hh = h / 2;
    var at = { distance: 0, x: 0, y: 0 };

    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var px = x + 0.5 - hw;
        var py = y + 0.5 - hh;
        edgeOf(px, py, hw, hh, rScaled, at);
        var inside = -at.distance;
        var dx = 0, dy = 0;
        if (inside >= 0 && inside < bevelScaled) {
          var t = clamp(inside / bevelScaled, 0, 1);
          // 0kzh/glisse optics.ts 官方弯曲曲线：1 - sqrt((2 - t) * t)
          var mag = 1 - Math.sqrt(Math.max(0, (2 - t) * t));
          dx = Math.sign(px) * at.x * mag;
          dy = Math.sign(py) * at.y * mag;
        }
        var idx = (y * w + x) * 4;
        d[idx] = clamp(Math.round(128 - dx * 127), 0, 255);
        d[idx + 1] = clamp(Math.round(128 - dy * 127), 0, 255);
        d[idx + 2] = 128;
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    var mapUrl = c.toDataURL('image/png');

    var id = 'lg-f-' + filterCache.size + '-' + rw + 'x' + rh;
    var defs = ensureDefs();
    var f = svgEl('filter', {
      id: id,
      x: '0%', y: '0%', width: '100%', height: '100%',
      'color-interpolation-filters': 'sRGB'
    });
    f.appendChild(svgEl('feImage', {
      href: mapUrl, x: '0%', y: '0%', width: '100%', height: '100%',
      preserveAspectRatio: 'none', result: 'map'
    }));

    var disp = Math.round(bendScale * dispersion * 0.16);
    if (disp >= 1) {
      f.appendChild(svgEl('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: bendScale + disp, xChannelSelector: 'R', yChannelSelector: 'G', result: 'rRaw' }));
      f.appendChild(svgEl('feColorMatrix', { in: 'rRaw', type: 'matrix', values: '1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0', result: 'rCh' }));
      f.appendChild(svgEl('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: bendScale, xChannelSelector: 'R', yChannelSelector: 'G', result: 'gRaw' }));
      f.appendChild(svgEl('feColorMatrix', { in: 'gRaw', type: 'matrix', values: '0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0', result: 'gCh' }));
      f.appendChild(svgEl('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: Math.max(1, bendScale - disp), xChannelSelector: 'R', yChannelSelector: 'G', result: 'bRaw' }));
      f.appendChild(svgEl('feColorMatrix', { in: 'bRaw', type: 'matrix', values: '0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0', result: 'bCh' }));
      f.appendChild(svgEl('feBlend', { in: 'rCh', in2: 'gCh', mode: 'screen', result: 'rg' }));
      f.appendChild(svgEl('feBlend', { in: 'rg', in2: 'bCh', mode: 'screen' }));
    } else {
      f.appendChild(svgEl('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: bendScale, xChannelSelector: 'R', yChannelSelector: 'G' }));
    }

    defs.appendChild(f);
    filterCache.set(key, id);
    return id;
  }

  function paintElement(el) {
    if (!el || !el.isConnected) return;
    if (document.documentElement.classList.contains('hx-lite')) return;
    var rect = el.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 12) return;

    var st = getComputedStyle(el);
    var radius = parseFloat(st.borderTopLeftRadius) || 0;
    var shine = parseFloat(st.getPropertyValue('--lg-rim-shine'));
    if (!isFinite(shine)) shine = 0.22;
    var edge = parseColour(st.getPropertyValue('--lg-edge').trim() || 'rgba(255,255,255,0.12)');
    var density = Math.min(window.devicePixelRatio || 1, 2);

    var rimUrl = rimPicture(rect.width, rect.height, radius, shine, edge, density);
    if (rimUrl) {
      el.style.setProperty('--lg-rim', 'url("' + rimUrl + '")');
      el.setAttribute('data-lg-rim', '');
    }

    // 仅对标记了 data-lg-refract 的焦点交互玻璃（顶栏、分段滑块、悬浮胶囊、主按钮）启用真实 SVG 折射滤镜
    if (refractsBackdrop() && el.hasAttribute('data-lg-refract')) {
      var bend = parseFloat(el.getAttribute('data-lg-bend')) || 16;
      var disp = parseFloat(el.getAttribute('data-lg-dispersion')) || 0.6;
      var fid = buildBezelFilter(rect.width, rect.height, radius, bend, disp);
      el.style.setProperty('--lg-filter', 'url(#' + fid + ')');
    }
  }

  function scheduleRepaint() {
    if (rafId) return;
    rafId = requestAnimationFrame(function () {
      rafId = 0;
      tracked.forEach(function (el) {
        if (!el.isConnected) {
          tracked.delete(el);
          return;
        }
        paintElement(el);
      });
    });
  }

  function observe(el) {
    if (!el || tracked.has(el)) return;
    tracked.add(el);
    if (!ro && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(function () { scheduleRepaint(); });
    }
    if (ro) ro.observe(el);
    paintElement(el);
  }

  var AUTO_SEL = '.lg-glass, [data-lg-glass], .tile, #musicCard, .card, .panel, .role-card, .store-card, .radar-card, .yaml-section, .update-bar';

  function scan(container) {
    var scope = container || document;
    var list = scope.querySelectorAll(AUTO_SEL);
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (!el.classList.contains('lg-glass') && (el.classList.contains('tile') || el.id === 'musicCard')) {
        el.classList.add('lg-press');
      }
      observe(el);
    }
  }

  function watchTheme() {
    if (typeof MutationObserver === 'undefined') return;
    new MutationObserver(function () { scheduleRepaint(); }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-hx-mode', 'class']
    });
  }

  function watchDom() {
    if (typeof MutationObserver === 'undefined' || !document.body) return;
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var nodes = records[i].addedNodes;
        for (var j = 0; j < nodes.length; j++) {
          var n = nodes[j];
          if (n && n.nodeType === 1) {
            if (n.matches && n.matches(AUTO_SEL)) observe(n);
            if (n.querySelectorAll) scan(n);
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  function boot() {
    watchTheme();
    watchDom();
    scan(document);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  root.HXGlisse = {
    scan: scan,
    paint: paintElement,
    repaintAll: scheduleRepaint,
    rimPicture: rimPicture,
    buildBezelFilter: buildBezelFilter
  };
})(window);
