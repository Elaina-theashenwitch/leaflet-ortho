# Leaflet – chồng orthophoto Bellus Road lên bản đồ

## Cấu trúc
```
leaflet-ortho/
├── index.html        Cách 1: ảnh PNG + L.imageOverlay (nhanh, đơn giản)
├── index-tif.html    Cách 2: đọc trực tiếp GeoTIFF bằng georaster-layer-for-leaflet
├── style.css
├── js/common.js      Bản đồ nền, thanh chỉnh độ mờ, click xem tọa độ
├── js/spectral.js    Phân tích phổ
├── js/detection.js   Lớp bounding box và nút chạy YOLOE trên bản đồ
├── js/detection-worker.js  chạy YOLOE trong trình duyệt bằng WebAssembly
├── detection/        Nhận diện nhà bằng YOLOE (Python, gộp từ bellus-yoloe)
│   ├── server.py             máy chủ bản đồ và API Python tùy chọn
│   ├── export_browser.py     xuất mô hình ONNX và ảnh cho trình duyệt
│   ├── bellus_detection.py   chạy YOLOE, xuất luôn data/detections.geojson
│   ├── georef.py             đổi bounding box pixel → GeoJSON WGS84
│   ├── requirements.txt
│   ├── models/yoloe-26s-seg.pt
│   └── outputs/              kết quả mỗi lần chạy (không đưa lên git)
└── data/
    ├── bellus-road-orthophoto.png   (đã chiếu sang EPSG:3857, nền trong suốt)
    ├── bellus-road-orthophoto.tif   (file gốc, EPSG:32617 – UTM 17N)
    └── detections.geojson           (nhà phát hiện bởi YOLOE, WGS84)
```

## Chạy nhận diện trong trình duyệt

Mở [bản đồ trên GitHub Pages](https://elaina-theashenwitch.github.io/leaflet-ortho/),
bật lớp **Phát hiện nhà (YOLOE)** rồi bấm **Chạy nhận diện**. Trình duyệt tải
mô hình ONNX (~39 MB) ở lần chạy đầu và dùng WebAssembly để nhận diện
trên ảnh Bellus Road. Mô hình quét toàn ảnh với ngưỡng 8%, dùng mái nhà
cạnh bể bơi cùng hai mái nhà khác làm mẫu. Thanh **Ngưỡng tin cậy** lọc
các khung đã nhận diện. Nút **Tải GeoJSON** tải kết quả đang hiển thị.

Cả bản đồ PNG và GeoTIFF dùng cùng mô hình. Để thử cục bộ, có thể mở qua Live Server
hoặc `python -m http.server 5500`.

### Xuất lại mô hình cho trình duyệt

Đặt trọng số gốc `yoloe-26s-seg.pt` vào `detection/models/`. Từ thư mục dự án,
dùng môi trường Python với các thư viện trong `detection/requirements.txt`, cài thêm
`onnx` rồi chạy `python detection/export_browser.py`. Script ghi mô hình, ảnh
và cấu hình tọa độ vào `data/`.

Mô hình ONNX được xuất từ YOLOE-26s của Ultralytics với các khung mẫu của
Bellus Road. Các nguồn để tái tạo là [mã Ultralytics](https://github.com/ultralytics/ultralytics),
[trọng số YOLOE gốc](https://github.com/ultralytics/assets/releases/download/v8.4.0/yoloe-26s-seg.pt) và
[`detection/export_browser.py`](detection/export_browser.py).
Phần mô hình YOLOE được phân phối theo [AGPL-3.0](detection/YOLOE-LICENSE.txt).

### Máy chủ Python tùy chọn

Dùng Python 3.11 hoặc 3.12. Từ thư mục `leaflet-ortho`, chạy:

```powershell
python -m pip install -r detection/requirements.txt
python detection/server.py
```

Máy chủ phục vụ bản đồ và API nhận diện Python `POST /api/detections`.
Mặc định máy chủ lắng nghe ở `127.0.0.1:5500`. Có thể đổi cổng bằng `--port`.
Để mở từ thiết bị khác trong cùng mạng, chạy `python detection/server.py --bind 0.0.0.0`
và truy cập địa chỉ IP của máy chạy Python qua cổng 5500.

## Xem bản đồ tĩnh trong VS Code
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

## Phát hiện nhà (YOLOE)
Bật **Phát hiện nhà (YOLOE)** trong ô chọn lớp ở một trong hai trang.
Lớp đọc kết quả có sẵn từ `data/detections.geojson` khi mở lần đầu.
- Mỗi nhà là một khung tô màu theo độ tin cậy (xanh ≥ 50 %, vàng 30–50 %, cam < 30 %).
  Khung bị xoay vì ảnh gốc xoay ~53° so với hướng Bắc.
- Bảng bên trái: số nhà, tổng diện tích khung, thanh **ngưỡng tin cậy**, nút zoom tới các nhà,
  tải GeoJSON, tùy chọn hiện khung mẫu (reference) đã dùng để nhắc YOLOE.
- Click vào một nhà: độ tin cậy, diện tích khung (m²), tọa độ tâm, tọa độ pixel gốc.
- Đây là dự đoán của mô hình, chưa kiểm chứng.

### Chạy lại nhận diện
Cần Python 3.11 hoặc 3.12. Mở terminal trong thư mục `detection`:
```
python -m pip install -r requirements.txt
python bellus_detection.py
```
Mặc định script đọc `../data/bellus-road-orthophoto_utm17n_georef.tif` (cùng pixel với ảnh gốc của
bellus-yoloe, nhưng georeference đã nắn). Chạy xong, kết quả lưu trong `detection/outputs/bellus/<thời-gian>/`
và tự chép `detections.geojson` sang `data/`; tải lại trang web là thấy kết quả mới.

Các tùy chọn của bellus-yoloe vẫn dùng được, ví dụ:
```
python bellus_detection.py --conf 0.08 --reference-box 635 254 666 289 --reference-box 650 347 678 366 --reference-box 528 165 552 189
python bellus_detection.py --select-reference
```
Chỉ chuyển một file `detections.json` có sẵn sang GeoJSON:
```
python georef.py outputs/bellus/<thời-gian>/detections.json
```
File trọng số `models/yoloe-26s-seg.pt` (~31 MB) và thư mục `outputs/` không đưa lên git (xem `.gitignore`).
Nếu máy khác thiếu file trọng số, chép từ dự án bellus-yoloe vào `detection/models/`.
