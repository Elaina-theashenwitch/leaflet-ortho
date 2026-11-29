// Hàm dùng chung cho cả 2 trang

function createBaseMap() {
  const map = L.map('map', { maxZoom: 24 });

  const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 24,
    maxNativeZoom: 19,
    attribution: '&copy; OpenStreetMap contributors'
  }).addTo(map);

  const esri = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 24, maxNativeZoom: 19, attribution: 'Tiles &copy; Esri' }
  );

  const layersCtrl = L.control
    .layers({ 'OpenStreetMap': osm, 'Esri vệ tinh': esri }, {}, { collapsed: false })
    .addTo(map);

  L.control.scale({ metric: true, imperial: false }).addTo(map);

  // Click lên bản đồ để xem tọa độ (khi bật "Phân tích phổ" sẽ hiện thêm giá trị phổ)
  map.on('click', e => {
    let html = `${e.latlng.lat.toFixed(8)}, ${e.latlng.lng.toFixed(8)}`;
    if (typeof map.spectralInfo === 'function') html += map.spectralInfo(e.latlng);
    L.popup().setLatLng(e.latlng).setContent(html).openOn(map);
  });

  return { map, layersCtrl };
}

function addOpacitySlider(map, layer) {
  const Ctrl = L.Control.extend({
    onAdd() {
      const div = L.DomUtil.create('div', 'ctrl');
      div.innerHTML =
        'Độ mờ ảnh <input type="range" min="0" max="1" step="0.05" value="0.85">';
      L.DomEvent.disableClickPropagation(div);
      div.querySelector('input').addEventListener('input', e => {
        layer.setOpacity(+e.target.value);
      });
      return div;
    }
  });
  new Ctrl({ position: 'topright' }).addTo(map);
}

function addInfo(map, bounds) {
  const Ctrl = L.Control.extend({
    onAdd() {
      const div = L.DomUtil.create('div', 'ctrl info');
      const sw = bounds.getSouthWest();
      const ne = bounds.getNorthEast();
      const w = map.distance(sw, L.latLng(sw.lat, ne.lng)).toFixed(1);
      const h = map.distance(sw, L.latLng(ne.lat, sw.lng)).toFixed(1);
      div.innerHTML =
        `<b>Bounds</b><br>SW: ${sw.lat.toFixed(8)}, ${sw.lng.toFixed(8)}` +
        `<br>NE: ${ne.lat.toFixed(8)}, ${ne.lng.toFixed(8)}` +
        `<br>Kích thước: ${w} m × ${h} m`;
      return div;
    }
  });
  new Ctrl({ position: 'bottomright' }).addTo(map);
}
