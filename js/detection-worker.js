const runtimeUrl = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
const manifestUrl = new URL('../data/bellus-browser.json', self.location.href);
let detector;

async function downloadModel(url, modelBytes) {
  const status = 'Đang tải mô hình YOLOE…';
  self.postMessage({ status });
  const response = await fetch(url);
  if (!response.ok) throw new Error('Không tải được mô hình YOLOE.');
  const encoding = response.headers.get('content-encoding');
  // Fetch exposes decoded bytes, even if the CDN sends a compressed response.
  const length = modelBytes ?? (encoding && encoding !== 'identity'
    ? 0 : Number(response.headers.get('content-length')));
  if (!response.body || !(length > 0)) {
    return response.arrayBuffer();
  }

  let loaded = 0;
  let percent = 0;
  self.postMessage({ status, progress: percent });
  const stream = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      const next = Math.min(100, Math.floor(100 * loaded / length));
      if (next !== percent) {
        percent = next;
        self.postMessage({ status, progress: percent });
      }
      controller.enqueue(chunk);
    }
  }));
  return new Response(stream).arrayBuffer();
}

async function loadDetector() {
  const response = await fetch(manifestUrl);
  if (!response.ok) throw new Error('Không tải được cấu hình nhận diện Bellus Road.');
  const config = await response.json();
  if (!self.ort) importScripts(runtimeUrl + 'ort.wasm.min.js');
  if (!self.proj4) importScripts('https://cdn.jsdelivr.net/npm/proj4@2.19.10/dist/proj4.js');
  ort.env.wasm.wasmPaths = runtimeUrl;
  ort.env.wasm.numThreads = 1;

  const [model, imageResponse] = await Promise.all([
    downloadModel(new URL(config.model, manifestUrl), config.modelBytes),
    fetch(new URL(config.image, manifestUrl))
  ]);
  if (!imageResponse.ok) throw new Error('Không tải được ảnh đầu vào Bellus Road.');
  self.postMessage({ status: 'Đang khởi tạo mô hình YOLOE…' });
  const bitmap = await createImageBitmap(await imageResponse.blob());
  const image = prepareImage(bitmap, config.inputSize);
  bitmap.close();
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  return { config, session, image };
}

function prepareImage(bitmap, [width, height]) {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const source = canvas.getContext('2d');
  source.drawImage(bitmap, 0, 0);
  const pixels = source.getImageData(0, 0, canvas.width, canvas.height).data;
  source.globalCompositeOperation = 'destination-over';
  source.fillStyle = 'black';
  source.fillRect(0, 0, canvas.width, canvas.height);

  const scale = Math.min(width / canvas.width, height / canvas.height);
  const resizedWidth = Math.round(canvas.width * scale);
  const resizedHeight = Math.round(canvas.height * scale);
  const left = Math.floor((width - resizedWidth) / 2);
  const top = Math.floor((height - resizedHeight) / 2);
  const input = new OffscreenCanvas(width, height).getContext('2d');
  input.fillStyle = '#727272';
  input.fillRect(0, 0, width, height);
  input.drawImage(canvas, left, top, resizedWidth, resizedHeight);
  const rgba = input.getImageData(0, 0, width, height).data;
  const plane = width * height;
  const rgb = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    rgb[i] = rgba[4 * i] / 255;
    rgb[plane + i] = rgba[4 * i + 1] / 255;
    rgb[2 * plane + i] = rgba[4 * i + 2] / 255;
  }
  return {
    width: canvas.width, height: canvas.height, pixels, scale, left, top,
    tensor: new ort.Tensor('float32', rgb, [1, 3, height, width])
  };
}

function boxArea([x1, y1, x2, y2]) {
  return (x2 - x1) * (y2 - y1);
}

function overlaps(a, b) {
  const intersection = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
    * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const areaA = boxArea(a);
  const areaB = boxArea(b);
  // The box-only model can also propose a larger box over the same roof.
  return intersection / (areaA + areaB - intersection) > 0.40
    || intersection / Math.min(areaA, areaB) > 0.75;
}

function selectBoxes(values, image, threshold) {
  const { width, height, pixels, scale, left, top } = image;
  const candidates = [];
  const clip = (value, size) => Math.min(size, Math.max(0, value));
  for (let i = 0; i < values.length; i += 5) {
    const confidence = values[i + 4];
    if (!(confidence >= threshold)) continue;
    const x1 = clip((values[i] - left) / scale, width);
    const y1 = clip((values[i + 1] - top) / scale, height);
    const x2 = clip((values[i + 2] - left) / scale, width);
    const y2 = clip((values[i + 3] - top) / scale, height);
    if (x2 - x1 < 3 || y2 - y1 < 3) continue;
    const x = Math.floor((x1 + x2) / 2);
    const y = Math.floor((y1 + y2) / 2);
    if (pixels[4 * (y * width + x) + 3]) candidates.push({ box: [x1, y1, x2, y2], confidence });
  }
  const selected = [];
  for (const candidate of candidates.sort((a, b) => b.confidence - a.confidence)) {
    if (!selected.some(item => overlaps(item.box, candidate.box))) selected.push(candidate);
  }
  return selected;
}

function toGeoJSON(detections, config) {
  const [a, b, c, d, e, f] = config.affine;
  const zone = config.epsg % 100;
  const projection = `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs`;
  const toWgs84 = proj4(projection, 'EPSG:4326');
  const locate = (x, y) => toWgs84.forward([a * x + b * y + c, d * x + e * y + f]);
  const features = detections.map(({ box, confidence }, index) => {
    const [x1, y1, x2, y2] = box;
    const ring = [
      locate(x1, y1), locate(x2, y1), locate(x2, y2), locate(x1, y2), locate(x1, y1)
    ];
    const [lon, lat] = locate((x1 + x2) / 2, (y1 + y2) / 2);
    return {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {
        id: index + 1, label: 'building_like', confidence, source: 'whole_image',
        pixel_xyxy: box, center: [lat, lon],
        area_m2: Number((boxArea(box) * Math.abs(a * e - b * d)).toFixed(1))
      }
    };
  });
  return {
    type: 'FeatureCollection', name: 'yoloe_building_detections',
    metadata: {
      model: config.model, mode: 'YOLOE trên trình duyệt', classes: ['building'],
      confidence_threshold: config.confidenceThreshold, count: features.length,
      source_crs: `EPSG:${config.epsg}`, georef_image: config.sourceImage,
      image_size: config.imageSize, reference_boxes: config.referenceBoxes
    },
    features
  };
}

self.onmessage = async () => {
  try {
    if (!detector) {
      detector = loadDetector().catch(error => {
        detector = null;
        throw error;
      });
    }
    const { config, session, image } = await detector;
    self.postMessage({ status: 'YOLOE đang phân tích ảnh Bellus Road trong trình duyệt…' });
    const { boxes } = await session.run({ image: image.tensor });
    const detections = selectBoxes(boxes.data, image, config.confidenceThreshold);
    boxes.dispose();
    self.postMessage({ result: toGeoJSON(detections, config) });
  } catch (error) {
    self.postMessage({ error: error.message || 'Trình duyệt không chạy được YOLOE.' });
  }
};
