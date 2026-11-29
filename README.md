# Leaflet – chồng orthophoto Bellus Road lên bản đồ

## Cấu trúc
```
leaflet-ortho/
├── index.html        Cách 1: ảnh PNG + L.imageOverlay (nhanh, đơn giản)
├── index-tif.html    Cách 2: đọc trực tiếp GeoTIFF bằng georaster-layer-for-leaflet
├── style.css
├── js/common.js      Bản đồ nền, thanh chỉnh độ mờ, click xem tọa độ
└── data/
    ├── bellus-road-orthophoto.png   (đã chiếu sang EPSG:3857, nền trong suốt)
    └── bellus-road-orthophoto.tif   (file gốc, EPSG:32617 – UTM 17N)
```

## Chạy trong VS Code
1. File → Open Folder… → chọn thư mục `leaflet-ortho`.
2. Cài extension **Live Server** (tác giả Ritwick Dey).
3. Chuột phải `index.html` → **Open with Live Server**.
   Trình duyệt mở `http://127.0.0.1:5500/index.html`.
4. Thử cách 2: đổi URL thành `/index-tif.html`.

Không mở file bằng double-click (`file://`) vì trình duyệt sẽ chặn `fetch` file TIF.

Không có Live Server thì mở terminal trong VS Code và chạy:
```
python -m http.server 5500
```
rồi vào `http://localhost:5500`.

## Về việc nắn ảnh
Thông tin tọa độ trong file TIF gốc bị sai: ghi pixel = 0,01 m (ảnh chỉ rộng ~8 m) và ảnh
không quay về hướng Bắc. Ảnh đã được nắn lại bằng cách khớp ngã tư Bellus Road × State Road,
các trục đường trên OpenStreetMap và vài ngôi nhà nhìn thấy trên ảnh vệ tinh:

- Độ phân giải thực tế: ~1,04 m/pixel
- Ảnh gốc bị xoay ~53° so với hướng Bắc
- Sai lệch còn lại so với OSM: khoảng 2–5 m

File trong `data/`:
- `bellus-road-orthophoto.png` – đã xoay về hướng Bắc, chiếu EPSG:3857, dùng cho `index.html`
- `bellus-road-orthophoto.tif` – cùng nội dung, GeoTIFF EPSG:3857, dùng cho `index-tif.html`
- `bellus-road-orthophoto_utm17n_georef.tif` – ảnh gốc giữ nguyên pixel, chỉ sửa georeference
  (UTM 17N, có xoay) để mở trong QGIS/ArcGIS

Nếu thấy lệch, click lên bản đồ để lấy tọa độ rồi chỉnh `bounds` trong `index.html`.

## Phân tích phổ
Tick **Phân tích phổ** trong ô chọn lớp (góc trên bên phải) để bật. Code nằm trong `js/spectral.js`.
- Ảnh chỉ có 3 kênh R, G, B (không có kênh cận hồng ngoại), nên dùng chỉ số thực vật khả kiến:
  VARI, GLI, NGRDI, ExG.
- Lớp chỉ số tô màu đỏ → vàng → xanh (kéo giãn theo phân vị 2–98 %).
- Bảng bên trái: công thức, chú giải màu, histogram chỉ số và histogram R/G/B, thống kê
  (min, max, trung bình, độ lệch chuẩn, % và diện tích thực vật).
- Click lên ảnh: hiện giá trị R, G, B và giá trị chỉ số tại điểm đó.
- Cần mở qua Live Server hoặc GitHub Pages (không mở bằng file://) để đọc được pixel ảnh.
