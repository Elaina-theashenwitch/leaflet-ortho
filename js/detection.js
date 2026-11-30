// =====================================================================
// PHÁT HIỆN NHÀ (YOLOE)
// Vẽ các bounding box WGS84 từ GeoJSON có sẵn hoặc từ YOLOE trong trình duyệt.
// Lớp "Phát hiện nhà (YOLOE)" được thêm vào cùng ô chọn lớp với OSM / Esri,
// tắt mặc định giống "Phân tích phổ" nên không ảnh hưởng các tính năng cũ.
// =====================================================================

const DETECTIONS_URL = 'data/detections.geojson';

function addHouseDetection(map, layersCtrl, url = DETECTIONS_URL) {
  const D = {
    data: null, minConf: 0, showRefs: false, loading: false, running: false,
    downloadUrl: url, runStatus: '', runProgress: null, loadError: ''
  };
  let detector;

  // Pane riêng, nằm trên ảnh orthophoto (400) và lớp phân tích phổ (450)
  if (!map.getPane('detectionPane')) {
    map.createPane('detectionPane');
    map.getPane('detectionPane').style.zIndex = 460;
  }

  const confColor = c => (c >= 0.5 ? '#00e676' : c >= 0.3 ? '#ffd600' : '#ff6d00');

  const housesLayer = L.geoJSON(null, {
    pane: 'detectionPane',
    bubblingMouseEvents: false, // click vào nhà mở popup của nhà, không mở popup tọa độ
    filter: f => f.properties.confidence >= D.minConf,
    style: f => ({
      color: confColor(f.properties.confidence),
      weight: 2, fillOpacity: 0.15
    }),
    onEachFeature: (f, layer) => {
      const p = f.properties;
      layer.bindPopup(
        `<b>Nhà #${p.id}</b> <span style="color:#777">(${p.label || 'building'})</span>` +
        `<br>Độ tin cậy: <b>${(p.confidence * 100).toFixed(1)}%</b>` +
        (p.area_m2 != null ? `<br>Diện tích hộp: ${p.area_m2.toLocaleString('vi-VN')} m²` : '') +
        `<br>Tâm: ${p.center[0].toFixed(7)}, ${p.center[1].toFixed(7)}` +
        `<br><span style="color:#777;font-size:11px">Pixel: [${p.pixel_xyxy.map(v => v.toFixed(0)).join(', ')}] · ${p.source}</span>`
      );
      layer.bindTooltip(`#${p.id} · ${(p.confidence * 100).toFixed(0)}%`, { direction: 'top', sticky: true });
    }
  });
  const refsLayer = L.geoJSON(null, {
    pane: 'detectionPane', interactive: false,
    style: { color: '#00e5ff', weight: 1.5, dashArray: '4 3', fill: false }
  });
  const group = L.layerGroup([housesLayer]);
  layersCtrl.addOverlay(group, 'Phát hiện nhà (YOLOE)');

  // ---------- Bảng điều khiển ----------
  const Panel = L.Control.extend({
    onAdd() {
      const div = L.DomUtil.create('div', 'ctrl detection');
      div.innerHTML = `
        <div class="dt-head">Phát hiện nhà (YOLOE)</div>
        <div class="dt-actions">
          <button id="dt-run" type="button">Chạy nhận diện</button>
        </div>
        <div class="dt-meta" id="dt-status" role="status"></div>
        <div class="dt-progress" id="dt-progress" hidden>
          <progress id="dt-progress-bar" max="100" aria-labelledby="dt-status"></progress>
          <span id="dt-progress-value" aria-hidden="true"></span>
        </div>
        <div id="dt-count">Đang tải…</div>
        <label>Ngưỡng tin cậy: <b id="dt-conf-val">0%</b>
          <input id="dt-conf" type="range" min="0" max="1" step="0.01" value="0">
        </label>
        <label><input id="dt-refs" type="checkbox"> Hiện khung mẫu (reference)</label>
        <div class="dt-legend">
          <span><i style="background:#00e676"></i>≥ 50%</span>
          <span><i style="background:#ffd600"></i>30–50%</span>
          <span><i style="background:#ff6d00"></i>&lt; 30%</span>
        </div>
        <div class="dt-actions">
          <button id="dt-zoom" type="button">Zoom tới các nhà</button>
          <a id="dt-dl" download="detections.geojson">Tải GeoJSON</a>
        </div>
        <div class="dt-meta" id="dt-meta"></div>
        <div class="sp-note">Dự đoán của mô hình, chưa kiểm chứng. Kiểm tra lại trước khi dùng để đếm nhà.</div>`;
      L.DomEvent.disableClickPropagation(div);
      L.DomEvent.disableScrollPropagation(div);
      return div;
    }
  });
  const panel = new Panel({ position: 'topleft' });
  let panelEl = null;

  function showPanel() {
    if (panelEl) return;
    panel.addTo(map);
    panelEl = panel.getContainer();
    panelEl.querySelector('#dt-run').addEventListener('click', runDetection);
    renderRunStatus();
    const conf = panelEl.querySelector('#dt-conf');
    conf.value = D.minConf;
    conf.addEventListener('input', e => { D.minConf = +e.target.value; render(); });
    const refs = panelEl.querySelector('#dt-refs');
    refs.checked = D.showRefs;
    refs.addEventListener('change', e => {
      D.showRefs = e.target.checked;
      D.showRefs ? group.addLayer(refsLayer) : group.removeLayer(refsLayer);
    });
    panelEl.querySelector('#dt-zoom').addEventListener('click', () => {
      const b = housesLayer.getBounds();
      if (b.isValid()) map.fitBounds(b, { paddingTopLeft: [panelEl.offsetWidth + 40, 40], paddingBottomRight: [40, 40], maxZoom: 20 });
    });
    if (D.data) render();
    else if (D.loadError) panelEl.querySelector('#dt-count').textContent = D.loadError;
  }
  function hidePanel() {
    if (!panelEl) return;
    panel.remove();
    panelEl = null;
  }

  function render() {
    if (!D.data) return;
    housesLayer.clearLayers();
    housesLayer.addData(D.data);
    if (!panelEl) return;
    const shown = housesLayer.getLayers().length;
    const total = D.data.features.length;
    const area = housesLayer.getLayers()
      .reduce((s, l) => s + (l.feature.properties.area_m2 || 0), 0);
    panelEl.querySelector('#dt-conf-val').textContent = `${Math.round(D.minConf * 100)}%`;
    panelEl.querySelector('#dt-dl').href = D.downloadUrl;
    panelEl.querySelector('#dt-count').innerHTML =
      `Hiển thị <b>${shown}</b> / ${total} nhà` +
      (area ? `<br>Tổng diện tích hộp: ${Math.round(area).toLocaleString('vi-VN')} m²` : '');
    const m = D.data.metadata || {};
    panelEl.querySelector('#dt-meta').textContent =
      [m.model, m.mode && `chế độ ${m.mode}`, m.confidence_threshold != null && `conf ≥ ${m.confidence_threshold}`]
        .filter(Boolean).join(' · ');
  }

  function renderRunStatus() {
    if (!panelEl) return;
    panelEl.querySelector('#dt-run').disabled = D.running;
    const status = panelEl.querySelector('#dt-status');
    if (status.textContent !== D.runStatus) status.textContent = D.runStatus;
    const progress = panelEl.querySelector('#dt-progress-bar');
    panelEl.querySelector('#dt-progress').hidden = !D.running;
    if (D.runProgress === null) progress.removeAttribute('value');
    else progress.value = D.runProgress;
    panelEl.querySelector('#dt-progress-value').textContent = D.runProgress === null ? '' : `${D.runProgress}%`;
  }

  function setDetections(gj) {
    D.data = gj;
    refsLayer.clearLayers();
    refsLayer.addData({ type: 'FeatureCollection', features: gj.metadata?.reference_boxes || [] });
    render();
  }

  async function runDetection() {
    if (D.running) return;
    D.running = true;
    D.runStatus = 'Đang khởi động YOLOE…';
    D.runProgress = null;
    renderRunStatus();
    try {
      const gj = await new Promise((resolve, reject) => {
        detector ||= new Worker('js/detection-worker.js');
        detector.onmessage = ({ data }) => {
          if (data.status) {
            D.runStatus = data.status;
            D.runProgress = data.progress ?? null;
            renderRunStatus();
          } else if (data.error) {
            reject(new Error(data.error));
          } else {
            resolve(data.result);
          }
        };
        detector.onerror = event => {
          detector.terminate();
          detector = null;
          reject(new Error(event.message || 'Không khởi động được YOLOE trong trình duyệt.'));
        };
        detector.postMessage('detect');
      });
      if (D.downloadUrl !== url) URL.revokeObjectURL(D.downloadUrl);
      D.downloadUrl = URL.createObjectURL(new Blob([JSON.stringify(gj)], { type: 'application/geo+json' }));
      setDetections(gj);
      D.runStatus = `Nhận diện xong · ${gj.features.length} bounding box.`;
    } catch (err) {
      D.runStatus = err.message || 'Trình duyệt không chạy được YOLOE.';
    } finally {
      D.running = false;
      D.runProgress = null;
      renderRunStatus();
    }
  }

  function load() {
    if (D.data || D.loading) return;
    D.loading = true;
    D.loadError = '';
    if (panelEl) panelEl.querySelector('#dt-count').textContent = 'Đang tải…';
    fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`Không tải được ${url} (${res.status}). Chạy detection/bellus_detection.py để tạo file.`);
        return res.json();
      })
      .then(gj => { if (!D.data) setDetections(gj); })
      .catch(err => {
        console.error(err);
        D.loadError = err.message;
        if (panelEl && !D.data) panelEl.querySelector('#dt-count').textContent = D.loadError;
      })
      .finally(() => { D.loading = false; });
  }

  // ---------- Bật / tắt từ ô chọn lớp ----------
  group.on('add', () => { showPanel(); load(); });
  group.on('remove', hidePanel);

  return group;
}
