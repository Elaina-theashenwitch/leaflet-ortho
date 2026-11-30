"""Run this file in PyCharm. Outputs are saved beside this script.

Tích hợp leaflet-ortho: ảnh đầu vào mặc định là ../data/bellus-road-orthophoto_utm17n_georef.tif
(cùng pixel với bellus_orthophoto.tif gốc, nhưng georeference đã nắn). Sau khi chạy xong,
kết quả được chuyển sang ../data/detections.geojson để trang Leaflet hiển thị (lớp "Phát hiện nhà").

CLI: python bellus_detection.py --tile-only
     python bellus_detection.py --mode text --classes building "swimming pool"
Pixel coordinates use the ORIGINAL image, never the resized inference image.
"""
import argparse
import csv
import json
import os
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

IMAGE_PATH = Path(__file__).resolve().parent.parent / 'data' / 'bellus-road-orthophoto_utm17n_georef.tif'
TILE_SIZE = 256
OVERLAP = 0.30
CLASSES = ["building"]  # Other examples: "storage shed", "swimming pool"
CONFIDENCE = 0.15
BELLUS_VISUAL_CONFIDENCE = 0.08
MODEL = "yoloe-26s-seg.pt"
# Roof beside the swimming pool, followed by two roofs across the intersection.
REFERENCE_BOXES = [[528, 165, 552, 189], [635, 254, 666, 289], [650, 347, 678, 366]]


def starts(length, size, stride):
    """Keep regular stride; pad the final tile instead of moving its origin."""
    positions = [0]
    while positions[-1] + size < length:
        positions.append(positions[-1] + stride)
    return positions


def suppress_duplicates(items, threshold=0.40):
    """Per-class global NMS plus containment suppression for clipped edge boxes."""
    pending = sorted(items, key=lambda d: d['confidence'], reverse=True)
    kept = []
    while pending:
        best = pending.pop(0)
        kept.append(best)
        survivors = []
        a = best['xyxy']
        area_a = (a[2]-a[0]) * (a[3]-a[1])
        for other in pending:
            if other['class_id'] != best['class_id']:
                survivors.append(other)
                continue
            b = other['xyxy']
            area_b = (b[2]-b[0]) * (b[3]-b[1])
            intersection = max(0, min(a[2],b[2])-max(a[0],b[0])) * max(0, min(a[3],b[3])-max(a[1],b[1]))
            iou = intersection / max(area_a+area_b-intersection, 1e-9)
            contained = intersection / max(min(area_a, area_b), 1e-9)
            if iou <= threshold and contained <= 0.85:
                survivors.append(other)
        pending = survivors
    return kept


def draw_boxes(image, detections, offset=(0, 0), *, show_labels=True):
    result = image.copy()
    draw = ImageDraw.Draw(result)
    for i, item in enumerate(detections, 1):
        a = item['xyxy']
        box = [a[0]-offset[0], a[1]-offset[1], a[2]-offset[0], a[3]-offset[1]]
        draw.rectangle(box, outline='lime', width=2)
        if not show_labels:
            continue
        label = f"{i} {item['label']} {item['confidence']:.2f}"
        x, y = max(0, box[0]), max(0, box[1]-13)
        draw.text((x, y), label, fill='yellow', stroke_width=1, stroke_fill='black')
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description='Tile orthophoto and detect building-like objects with YOLOE.')
    parser.add_argument('--image', type=Path, default=IMAGE_PATH)
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parent/'outputs'/'bellus')
    parser.add_argument('--tile-size', type=int, default=TILE_SIZE)
    parser.add_argument('--overlap', type=float, default=OVERLAP)
    parser.add_argument('--classes', nargs='+', default=CLASSES)
    parser.add_argument('--conf', type=float)
    parser.add_argument('--model', default=MODEL)
    parser.add_argument('--mode', choices=['visual', 'text'], default='visual')
    parser.add_argument('--reference-box', nargs=4, type=float, action='append',
                        metavar=('X1','Y1','X2','Y2'), help='Repeat for multiple roof examples.')
    parser.add_argument('--select-reference', action='store_true', help='Draw roof examples in an OpenCV window.')
    parser.add_argument('--device', default='cpu', help='cpu or CUDA device index such as 0')
    parser.add_argument('--tile-only', action='store_true')
    parser.add_argument('--no-publish', action='store_true', help='Keep GeoJSON in the run directory.')
    args = parser.parse_args(argv)
    is_bellus = args.image.resolve() == IMAGE_PATH
    if args.conf is None:
        args.conf = BELLUS_VISUAL_CONFIDENCE if args.mode == 'visual' and is_bellus else CONFIDENCE
    if args.tile_size < 32 or not 0 <= args.overlap < 1 or not 0 < args.conf <= 1:
        parser.error('tile-size >= 32, 0 <= overlap < 1, 0 < conf <= 1 required')
    stride = max(1, round(args.tile_size * (1-args.overlap)))
    with Image.open(args.image) as source:
        tags = getattr(source, 'tag_v2', {})
        geo = {str(k): list(tags[k]) if isinstance(tags[k], tuple) else tags[k]
               for k in [33550, 33922, 34264, 34735, 34737] if k in tags}
        rgba = source.convert('RGBA')
    valid = np.array(rgba.getchannel('A')) > 0
    rgb = Image.new('RGB', rgba.size, 'black')
    rgb.paste(rgba, mask=rgba.getchannel('A'))
    width, height = rgb.size
    out = args.output / datetime.now().strftime('%Y%m%d_%H%M%S_%f')
    for folder in ['tiles', 'annotated_tiles']:
        (out/folder).mkdir(parents=True, exist_ok=True)
    records = []
    grid = rgb.copy()
    grid_draw = ImageDraw.Draw(grid)
    for y in starts(height, args.tile_size, stride):
        for x in starts(width, args.tile_size, stride):
            w, h = min(args.tile_size, width-x), min(args.tile_size, height-y)
            fraction = float(valid[y:y+h, x:x+w].mean())
            tile_id = f'tile_y{y:05d}_x{x:05d}'
            tile = Image.new('RGBA', (args.tile_size, args.tile_size), (0,0,0,0))
            tile.paste(rgba.crop((x,y,x+w,y+h)), (0,0))
            tile.save(out/'tiles'/f'{tile_id}.png')
            records.append(dict(id=tile_id, x=x, y=y, width=w, height=h,
                                valid_fraction=fraction, infer=fraction>0))
            grid_draw.rectangle((x,y,x+w-1,y+h-1), outline='yellow', width=1)
    grid.save(out/'tile_grid.jpg', quality=95)
    meta = dict(source=str(args.image), width=width, height=height, tile_size=args.tile_size,
                stride=stride, overlap_actual=1-stride/args.tile_size, tiles=records,
                source_geotiff_tags=geo,
                note='PNG tiles are not GeoTIFFs. Offsets refer to original pixels. Source georeferencing is unverified.')
    (out/'tiles_manifest.json').write_text(json.dumps(meta, indent=2), encoding='utf-8')
    print(f'Image: {width}x{height}; tiles: {len(records)}; stride: {stride}; overlap: {1-stride/args.tile_size:.2%}', flush=True)
    print(f'Output: {out}', flush=True)
    if args.tile_only:
        return out
    reference_boxes = None
    if args.mode == 'visual':
        if not Path(args.model).name.startswith('yoloe'):
            parser.error('Visual prompts require a YOLOE model.')
        if len(args.classes) != 1:
            parser.error('Visual mode uses one group. Use --classes building or --mode text for multiple classes.')
        reference_boxes = args.reference_box
        if args.select_reference:
            import cv2
            print('Draw each roof, press Enter/Space; press Esc when finished.', flush=True)
            selected = cv2.selectROIs('Select roof examples', np.array(rgb)[:,:,::-1].copy(), showCrosshair=True)
            cv2.destroyAllWindows()
            reference_boxes = [[int(x),int(y),int(x+w),int(y+h)] for x,y,w,h in selected if w>0 and h>0]
        elif reference_boxes is None and is_bellus and rgb.size == (749,865):
            reference_boxes = REFERENCE_BOXES
        if not reference_boxes:
            parser.error('Select examples with --select-reference or --reference-box X1 Y1 X2 Y2.')
        for x1,y1,x2,y2 in reference_boxes:
            if not (0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height):
                parser.error('Reference box must be inside the original image.')
        meta['reference_boxes'] = reference_boxes
        meta['reference_note'] = 'Manually chosen visual examples; output means visually similar, not independently verified houses.'
        (out/'tiles_manifest.json').write_text(json.dumps(meta, indent=2), encoding='utf-8')
        ref_view = rgb.copy()
        ref_draw = ImageDraw.Draw(ref_view)
        for box in reference_boxes:
            ref_draw.rectangle(box, outline='cyan', width=2)
        ref_view.save(out/'reference_examples.jpg', quality=95)
    try:
        cache = Path(__file__).resolve().parent/'models'/'cache'
        os.environ.setdefault('YOLO_CONFIG_DIR', str(cache/'ultralytics'))
        os.environ.setdefault('TORCH_HOME', str(cache/'torch'))
        os.environ.setdefault('XDG_CACHE_HOME', str(cache))
        from ultralytics import YOLOWorld, YOLOE
    except ImportError as exc:
        raise SystemExit('Tiles saved. Install: python -m pip install -r requirements.txt') from exc
    # Download weights into the project, independent of PyCharm working directory.
    models = Path(__file__).resolve().parent/'models'
    models.mkdir(exist_ok=True)
    model_path = Path(args.model)
    if not model_path.is_absolute():
        model_path = models/model_path
    model = (YOLOE if model_path.name.startswith('yoloe') else YOLOWorld)(str(model_path))
    reference_result = None
    if args.mode == 'visual':
        reference_result = model.predict(
            rgb, refer_image=rgb,
            visual_prompts={'bboxes':np.asarray(reference_boxes), 'cls':np.zeros(len(reference_boxes), dtype=int)},
            imgsz=1024, conf=args.conf, device=args.device, verbose=False)[0]
    else:
        model.set_classes(args.classes)
    detections = []

    def detect(image, x, y, w, h, tile_id, result=None):
        if result is None:
            result = model.predict(image, imgsz=640, conf=args.conf, iou=0.45,
                               classes=list(range(len(args.classes))),
                               device=args.device, verbose=False)[0]
        local = []
        for coords, score, cid in zip(result.boxes.xyxy.cpu().tolist(),
                                      result.boxes.conf.cpu().tolist(),
                                      result.boxes.cls.cpu().tolist()):
            x1,y1,x2,y2 = coords
            cx,cy = (x1+x2)/2, (y1+y2)/2
            if not (0 <= cx < w and 0 <= cy < h):
                continue
            if not valid[min(height-1,int(y+cy)), min(width-1,int(x+cx))]:
                continue
            box = [x+max(0,x1), y+max(0,y1), x+min(w,x2), y+min(h,y2)]
            if box[2]-box[0] < 3 or box[3]-box[1] < 3:
                continue
            item = dict(xyxy=box, confidence=score, class_id=int(cid),
                        label=(args.classes[0]+'_like' if args.mode == 'visual' else result.names[int(cid)]), source=tile_id)
            detections.append(item)
            local.append(item)
        return local

    for i, rec in enumerate(records, 1):
        if not rec['infer']:
            continue
        with Image.open(out/'tiles'/f"{rec['id']}.png") as t:
            tile = Image.new('RGB', t.size, 'black')
            tile.paste(t, mask=t.getchannel('A'))
        local = detect(tile, rec['x'], rec['y'], rec['width'], rec['height'], rec['id'])
        draw_boxes(tile, local, (rec['x'], rec['y'])).save(out/'annotated_tiles'/f"{rec['id']}.jpg")
        print(f'Tile {i}/{len(records)}: {len(local)} candidates', flush=True)
    # Whole-image pass helps recover objects split at tile boundaries.
    detect(rgb, 0, 0, width, height, 'whole_image', reference_result)
    merged = suppress_duplicates(detections)
    draw_boxes(rgb, merged, show_labels=False).save(out/'bounding_boxes.png')
    fields = ['id','label','confidence','x1','y1','x2','y2','center_x','center_y','source']
    with (out/'detections.csv').open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        for i, d in enumerate(merged, 1):
            x1,y1,x2,y2 = d['xyxy']
            writer.writerow(dict(id=i,label=d['label'],confidence=d['confidence'],
                                 x1=x1,y1=y1,x2=x2,y2=y2,center_x=(x1+x2)/2,
                                 center_y=(y1+y2)/2,source=d['source']))
    summary = dict(model=args.model, classes=args.classes, confidence=args.conf,
                   mode=args.mode, reference_boxes=reference_boxes,
                   candidates_before_nms=len(detections), count_after_nms=len(merged),
                   detections=merged, status='inference_complete',
                   note='Unverified model predictions, not ground-truth labels. NMS may merge nested same-class objects.')
    (out/'detections.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
    print(f'Done: {len(merged)} proposals after deduplication. Inspect bounding_boxes.png.', flush=True)
    try:
        export_for_leaflet(out/'detections.json', args.image, (width, height), publish=not args.no_publish)
    except Exception as exc:
        if args.no_publish:
            raise
        print(f'Bỏ qua xuất GeoJSON: {exc}', flush=True)
    return out


def export_for_leaflet(detections_json, image_path, size, *, publish=True):
    """Ghi detections.geojson (WGS84) và tùy chọn chép sang ../data/."""
    from georef import GEOREF_IMAGE, LEAFLET_GEOJSON, export, read_georef
    georef_image = Path(image_path)
    if georef_image.resolve() != GEOREF_IMAGE and GEOREF_IMAGE.exists() \
            and read_georef(GEOREF_IMAGE)[2] == tuple(size):
        # Ảnh cùng kích thước với ảnh Bellus (vd. bellus_orthophoto.tif có georef sai) -> dùng georef đã nắn
        georef_image = GEOREF_IMAGE
    path = export(detections_json, georef_image, LEAFLET_GEOJSON if publish else None)
    print(f'GeoJSON: {path}' + (f' -> {LEAFLET_GEOJSON}' if publish else ''), flush=True)


if __name__ == '__main__':
    main()

