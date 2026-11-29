// =====================================================================
// PHÂN TÍCH PHỔ
// Ảnh orthophoto chỉ có 3 kênh khả kiến R, G, B (không có kênh cận hồng
// ngoại NIR), nên dùng các chỉ số thực vật tính từ RGB.
// Lớp "Phân tích phổ" được thêm vào cùng ô chọn lớp với OSM / Esri.
// =====================================================================

const ORTHO_PNG = 'data/bellus-road-orthophoto.png';
const ORTHO_BOUNDS = L.latLngBounds(
  [41.22291993, -81.70861820],
  [41.22946278, -81.70054414]
);

// r, g, b nằm trong khoảng 0..1
const SPECTRAL_INDICES = {
  vari: {
    label: 'VARI',
    full: 'Visible Atmospherically Resistant Index = (G − R) / (G + R − B)',
    f: (r, g, b) => { const d = g + r - b; return d === 0 ? NaN : (g - r) / d; },
    clamp: [-1, 1], veg: 0
  },
  gli: {
    label: 'GLI',
    full: 'Green Leaf Index = (2G − R − B) / (2G + R + B)',
    f: (r, g, b) => { const d = 2 * g + r + b; return d === 0 ? NaN : (2 * g - r - b) / d; },
    clamp: [-1, 1], veg: 0
  },
  ngrdi: {
    label: 'NGRDI',
    full: 'Normalized Green-Red Difference Index = (G − R) / (G + R)',
    f: (r, g, b) => { const d = g + r; return d === 0 ? NaN : (g - r) / d; },
    clamp: [-1, 1], veg: 0
  },
  exg: {
    label: 'ExG',
    full: 'Excess Green = 2g − r − b (r, g, b đã chuẩn hóa theo tổng R+G+B)',
    f: (r, g, b) => { const s = r + g + b; return s === 0 ? NaN : (2 * g - r - b) / s; },
    clamp: [-1, 2], veg: 0.1
  }
};

// Bảng màu đỏ → vàng → xanh (RdYlGn)
const RAMP = [
  [165, 0, 38], [215, 48, 39], [244, 109, 67], [253, 174, 97], [254, 224, 139],
  [255, 255, 191], [217, 239, 139], [166, 217, 106], [102, 189, 99], [26, 152, 80], [0, 104, 55]
];
function rampColor(t) {
  t = Math.min(1, Math.max(0, t)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(t)), k = t - i;
  const a = RAMP[i], b = RAMP[i + 1];
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
const RAMP_CSS = 'linear-gradient(to right,' +
  RAMP.map((c, i) => `rgb(${c})${' ' + (i / (RAMP.length - 1) * 100).toFixed(0)}%`).join(',') + ')';

function addSpectralAnalysis(map, layersCtrl) {
  const S = {
    key: 'vari', w: 0, h: 0, rgba: null, values: null,
    lo: -1, hi: 1, loaded: false, active: false
  };

  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  // Pane riêng để lớp chỉ số luôn nằm trên ảnh orthophoto
  if (!map.getPane('spectralPane')) {
    map.createPane('spectralPane');
    map.getPane('spectralPane').style.zIndex = 450;
    map.getPane('spectralPane').style.pointerEvents = 'none';
  }
  const indexLayer = L.imageOverlay(BLANK, ORTHO_BOUNDS, {
    opacity: 1, interactive: false, pane: 'spectralPane'
  });
  const group = L.layerGroup([indexLayer]);
  layersCtrl.addOverlay(group, 'Phân tích phổ');

  // ---------- Bảng điều khiển ----------
  const Panel = L.Control.extend({
    onAdd() {
      const div = L.DomUtil.create('div', 'ctrl spectral');
      div.innerHTML = `
        <div class="sp-head">Phân tích phổ</div>
        <label>Chỉ số
          <select id="sp-index">
            ${Object.entries(SPECTRAL_INDICES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}
          </select>
        </label>
        <div class="sp-formula" id="sp-formula"></div>
        <div class="sp-legend" style="background:${RAMP_CSS}"></div>
        <div class="sp-legend-lbl"><span id="sp-lo"></span><span>thực vật →</span><span id="sp-hi"></span></div>
        <label>Độ mờ lớp chỉ số
          <input id="sp-opacity" type="range" min="0" max="1" step="0.05" value="1">
        </label>
        <div class="sp-sub">Histogram chỉ số</div>
        <canvas id="sp-hist-idx" width="260" height="70"></canvas>
        <div class="sp-sub">Histogram kênh R, G, B</div>
        <canvas id="sp-hist-rgb" width="260" height="70"></canvas>
        <table class="sp-stats" id="sp-stats"></table>
        <div class="sp-note">Click lên ảnh để xem giá trị phổ tại điểm đó.</div>`;
      L.DomEvent.disableClickPropagation(div);
      L.DomEvent.disableScrollPropagation(div);
      return div;
    }
  });
  const panel = new Panel({ position: 'bottomleft' });
  let panelEl = null;

  function showPanel() {
    if (panelEl) return;
    panel.addTo(map);
    panelEl = panel.getContainer();
    const sel = panelEl.querySelector('#sp-index');
    sel.value = S.key;
    sel.addEventListener('change', e => { S.key = e.target.value; compute(); });
    panelEl.querySelector('#sp-opacity').addEventListener('input', e => indexLayer.setOpacity(+e.target.value));
    if (S.loaded) { compute(); drawRgbHist(); }
  }
  function hidePanel() {
    if (!panelEl) return;
    panel.remove();
    panelEl = null;
  }

  // ---------- Đọc pixel ảnh ----------
  function loadImage() {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = S.w = img.naturalWidth;
      c.height = S.h = img.naturalHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      try {
        S.rgba = ctx.getImageData(0, 0, S.w, S.h).data;
      } catch (err) {
        alert('Không đọc được pixel ảnh. Hãy mở trang qua Live Server hoặc GitHub Pages, không mở bằng file://');
        return;
      }
      S.loaded = true;
      if (S.active) { compute(); drawRgbHist(); }
    };
    img.onerror = () => alert('Không tải được ' + ORTHO_PNG);
    img.src = ORTHO_PNG;
  }

  // ---------- Tính chỉ số + tô màu ----------
  function compute() {
    if (!S.loaded) return;
    const idx = SPECTRAL_INDICES[S.key];
    const n = S.w * S.h, px = S.rgba;
    const vals = new Float32Array(n);
    const valid = [];
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      if (px[o + 3] === 0) { vals[i] = NaN; continue; }
      let v = idx.f(px[o] / 255, px[o + 1] / 255, px[o + 2] / 255);
      if (Number.isFinite(v)) {
        v = Math.min(idx.clamp[1], Math.max(idx.clamp[0], v));
        vals[i] = v; valid.push(v);
      } else vals[i] = NaN;
    }
    S.values = vals;

    // Kéo giãn màu theo phân vị 2% – 98%
    const sorted = Float32Array.from(valid).sort();
    const q = p => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    S.lo = q(0.02); S.hi = q(0.98);
    if (S.hi <= S.lo) S.hi = S.lo + 1e-6;

    const out = document.createElement('canvas');
    out.width = S.w; out.height = S.h;
    const octx = out.getContext('2d');
    const od = octx.createImageData(S.w, S.h);
    for (let i = 0; i < n; i++) {
      const v = vals[i], o = i * 4;
      if (Number.isNaN(v)) { od.data[o + 3] = 0; continue; }
      const c = rampColor((v - S.lo) / (S.hi - S.lo));
      od.data[o] = c[0]; od.data[o + 1] = c[1]; od.data[o + 2] = c[2]; od.data[o + 3] = 255;
    }
    octx.putImageData(od, 0, 0);
    indexLayer.setUrl(out.toDataURL());

    // Thống kê
    let sum = 0, sum2 = 0, veg = 0;
    for (const v of valid) { sum += v; sum2 += v * v; if (v > idx.veg) veg++; }
    const mean = sum / valid.length;
    const std = Math.sqrt(Math.max(0, sum2 / valid.length - mean * mean));
    const pxArea = pixelAreaM2();

    if (!panelEl) return;
    panelEl.querySelector('#sp-formula').textContent = idx.full;
    panelEl.querySelector('#sp-lo').textContent = S.lo.toFixed(2);
    panelEl.querySelector('#sp-hi').textContent = S.hi.toFixed(2);
    panelEl.querySelector('#sp-stats').innerHTML = [
      ['Nhỏ nhất', sorted[0].toFixed(3)],
      ['Lớn nhất', sorted[sorted.length - 1].toFixed(3)],
      ['Trung bình', mean.toFixed(3)],
      ['Độ lệch chuẩn', std.toFixed(3)],
      [`Thực vật (${idx.label} > ${idx.veg})`, (veg / valid.length * 100).toFixed(1) + ' %'],
      ['Diện tích thực vật ≈', (veg * pxArea / 10000).toFixed(2) + ' ha'],
      ['Diện tích ảnh ≈', (valid.length * pxArea / 10000).toFixed(2) + ' ha']
    ].map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('');
    drawIndexHist(valid, idx);
  }

  function pixelAreaM2() {
    const sw = ORTHO_BOUNDS.getSouthWest(), ne = ORTHO_BOUNDS.getNorthEast();
    const wM = map.distance(sw, L.latLng(sw.lat, ne.lng));
    const hM = map.distance(sw, L.latLng(ne.lat, sw.lng));
    return (wM / S.w) * (hM / S.h);
  }

  // ---------- Histogram ----------
  function drawIndexHist(valid, idx) {
    const cv = panelEl.querySelector('#sp-hist-idx'), ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height, B = 64;
    const [a, b] = [S.lo - (S.hi - S.lo) * 0.25, S.hi + (S.hi - S.lo) * 0.25];
    const bins = new Array(B).fill(0);
    for (const v of valid) {
      const k = Math.floor((v - a) / (b - a) * B);
      if (k >= 0 && k < B) bins[k]++;
    }
    const max = Math.max(...bins) || 1;
    ctx.clearRect(0, 0, W, H);
    bins.forEach((c, k) => {
      const v = a + (k + 0.5) / B * (b - a);
      const col = rampColor((v - S.lo) / (S.hi - S.lo));
      ctx.fillStyle = `rgb(${col.map(Math.round)})`;
      const bh = c / max * (H - 12);
      ctx.fillRect(k * W / B, H - 12 - bh, W / B - 0.5, bh);
    });
    ctx.fillStyle = '#555'; ctx.font = '10px sans-serif';
    ctx.textAlign = 'left'; ctx.fillText(a.toFixed(2), 0, H - 1);
    ctx.textAlign = 'right'; ctx.fillText(b.toFixed(2), W, H - 1);
    // vạch ngưỡng thực vật
    const xv = (idx.veg - a) / (b - a) * W;
    if (xv > 0 && xv < W) {
      ctx.strokeStyle = '#000'; ctx.setLineDash([3, 2]);
      ctx.beginPath(); ctx.moveTo(xv, 0); ctx.lineTo(xv, H - 12); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  function drawRgbHist() {
    if (!panelEl || !S.loaded) return;
    const cv = panelEl.querySelector('#sp-hist-rgb'), ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    const h = [new Array(256).fill(0), new Array(256).fill(0), new Array(256).fill(0)];
    const px = S.rgba;
    for (let o = 0; o < px.length; o += 4) {
      if (px[o + 3] === 0) continue;
      h[0][px[o]]++; h[1][px[o + 1]]++; h[2][px[o + 2]]++;
    }
    const max = Math.max(...h[0], ...h[1], ...h[2]) || 1;
    ctx.clearRect(0, 0, W, H);
    ['rgba(220,40,40,.9)', 'rgba(30,160,60,.9)', 'rgba(40,90,220,.9)'].forEach((col, c) => {
      ctx.strokeStyle = col; ctx.beginPath();
      for (let i = 0; i < 256; i++) {
        const x = i / 255 * W, y = H - 12 - h[c][i] / max * (H - 14);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
    });
    ctx.fillStyle = '#555'; ctx.font = '10px sans-serif';
    ctx.textAlign = 'left'; ctx.fillText('0', 0, H - 1);
    ctx.textAlign = 'right'; ctx.fillText('255', W, H - 1);
  }

  // ---------- Giá trị tại điểm click ----------
  function pixelAt(latlng) {
    if (!S.loaded || !ORTHO_BOUNDS.contains(latlng)) return null;
    const crs = L.CRS.EPSG3857;
    const nw = crs.project(ORTHO_BOUNDS.getNorthWest());
    const se = crs.project(ORTHO_BOUNDS.getSouthEast());
    const p = crs.project(latlng);
    const x = Math.floor((p.x - nw.x) / (se.x - nw.x) * S.w);
    const y = Math.floor((p.y - nw.y) / (se.y - nw.y) * S.h);
    if (x < 0 || y < 0 || x >= S.w || y >= S.h) return null;
    const i = y * S.w + x, o = i * 4;
    if (S.rgba[o + 3] === 0) return null;
    return { r: S.rgba[o], g: S.rgba[o + 1], b: S.rgba[o + 2], v: S.values ? S.values[i] : NaN };
  }

  function spectralInfo(latlng) {
    const p = pixelAt(latlng);
    if (!p) return '';
    const idx = SPECTRAL_INDICES[S.key];
    const isVeg = p.v > idx.veg;
    return `<hr style="margin:4px 0">` +
      `<span style="color:#c22">R ${p.r}</span> · <span style="color:#1a1">G ${p.g}</span> · <span style="color:#24c">B ${p.b}</span>` +
      `<br><b>${idx.label}</b>: ${Number.isFinite(p.v) ? p.v.toFixed(3) : '—'}` +
      (Number.isFinite(p.v) ? ` (${isVeg ? 'thực vật' : 'không phải thực vật'})` : '');
  }

  // ---------- Bật / tắt từ ô chọn lớp ----------
  group.on('add', () => {
    S.active = true;
    map.spectralInfo = spectralInfo;
    showPanel();
    if (!S.rgba) loadImage();
  });
  group.on('remove', () => {
    S.active = false;
    map.spectralInfo = null;
    hidePanel();
  });

  return group;
}
