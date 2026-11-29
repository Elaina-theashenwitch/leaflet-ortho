"""Chuyển bounding box YOLOE (tọa độ pixel ảnh gốc) sang GeoJSON WGS84 cho Leaflet.

Không cần GDAL/pyproj: đọc thẳng tag GeoTIFF bằng Pillow và dùng công thức UTM ngược.

Ảnh `data/bellus-road-orthophoto_utm17n_georef.tif` của leaflet-ortho giữ nguyên pixel
của ảnh gốc (749 x 865, giống hệt `bellus_orthophoto.tif`) nhưng có georeference đã nắn
(UTM 17N, có xoay ~53°), nên một hộp chữ nhật trên ảnh sẽ thành một hình tứ giác xoay
trên bản đồ.

Dùng độc lập:
    python georef.py outputs/bellus/<thoi-gian>/detections.json
    -> ghi detections.geojson cạnh file json và chép sang ../data/detections.geojson
"""
import argparse
import json
import math
import shutil
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parent
GEOREF_IMAGE = PROJECT / 'data' / 'bellus-road-orthophoto_utm17n_georef.tif'
LEAFLET_GEOJSON = PROJECT / 'data' / 'detections.geojson'


# ---------------------------------------------------------------- GeoTIFF
def read_georef(path):
    """Trả về (affine, epsg). affine = (a, b, c, d, e, f):
    E = a*col + b*row + c ;  N = d*col + e*row + f  (col, row tính theo góc pixel)."""
    with Image.open(path) as im:
        tags = getattr(im, 'tag_v2', {})
        size = im.size
        if 34264 in tags:                      # ModelTransformationTag (có xoay)
            m = list(tags[34264])
            affine = (m[0], m[1], m[3], m[4], m[5], m[7])
        elif 33550 in tags and 33922 in tags:  # ModelPixelScale + ModelTiepoint
            sx, sy = tags[33550][0], tags[33550][1]
            i, j, _, x, y, _ = list(tags[33922])[:6]
            affine = (sx, 0.0, x - i * sx, 0.0, -sy, y + j * sy)
        else:
            raise ValueError(f'{path} không có thông tin georeference')
        epsg = None
        keys = list(tags.get(34735, []))
        for k in range(4, len(keys), 4):
            if keys[k] in (3072, 2048) and keys[k + 1] == 0:  # ProjectedCRS / GeographicCRS
                epsg = keys[k + 3]
                if keys[k] == 3072:
                    break
    return affine, epsg, size


def pixel_to_crs(affine, col, row):
    a, b, c, d, e, f = affine
    return a * col + b * row + c, d * col + e * row + f


def utm_to_latlon(easting, northing, zone, north=True):
    """UTM (WGS84) -> (lat, lon) độ. Sai số < 1 mm trong múi chiếu."""
    a = 6378137.0
    f = 1 / 298.257223563
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)
    k0 = 0.9996
    x = easting - 500000.0
    y = northing if north else northing - 10000000.0
    m = y / k0
    mu = m / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256))
    e1 = (1 - math.sqrt(1 - e2)) / (1 + math.sqrt(1 - e2))
    phi1 = (mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * math.sin(2 * mu)
            + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * math.sin(4 * mu)
            + (151 * e1 ** 3 / 96) * math.sin(6 * mu)
            + (1097 * e1 ** 4 / 512) * math.sin(8 * mu))
    s, c, t = math.sin(phi1), math.cos(phi1), math.tan(phi1)
    n1 = a / math.sqrt(1 - e2 * s * s)
    t1 = t * t
    c1 = ep2 * c * c
    r1 = a * (1 - e2) / (1 - e2 * s * s) ** 1.5
    d = x / (n1 * k0)
    lat = phi1 - (n1 * t / r1) * (
        d ** 2 / 2 - (5 + 3 * t1 + 10 * c1 - 4 * c1 ** 2 - 9 * ep2) * d ** 4 / 24
        + (61 + 90 * t1 + 298 * c1 + 45 * t1 ** 2 - 252 * ep2 - 3 * c1 ** 2) * d ** 6 / 720)
    lon = (d - (1 + 2 * t1 + c1) * d ** 3 / 6
           + (5 - 2 * c1 + 28 * t1 - 3 * c1 ** 2 + 8 * ep2 + 24 * t1 ** 2) * d ** 5 / 120) / c
    lon0 = math.radians((zone - 1) * 6 - 180 + 3)
    return math.degrees(lat), math.degrees(lon0 + lon)


def make_to_lonlat(epsg):
    if epsg == 4326:
        return lambda x, y: (x, y)
    if epsg and (32601 <= epsg <= 32660 or 32701 <= epsg <= 32760):
        zone, north = epsg % 100, epsg < 32700
        def conv(x, y):
            lat, lon = utm_to_latlon(x, y, zone, north)
            return lon, lat
        return conv
    raise ValueError(f'Chưa hỗ trợ hệ tọa độ EPSG:{epsg} (chỉ UTM WGS84 hoặc EPSG:4326)')


# ---------------------------------------------------------------- GeoJSON
def detections_to_geojson(summary, georef_image=GEOREF_IMAGE):
    affine, epsg, size = read_georef(georef_image)
    to_lonlat = make_to_lonlat(epsg)
    a, b, _, d, e, _ = affine
    px_area = abs(a * e - b * d) if epsg != 4326 else None  # m² mỗi pixel (UTM)

    def ring(x1, y1, x2, y2):
        pts = [(x1, y1), (x2, y1), (x2, y2), (x1, y2), (x1, y1)]
        out = []
        for col, row in pts:
            lon, lat = to_lonlat(*pixel_to_crs(affine, col, row))
            out.append([round(lon, 9), round(lat, 9)])
        return [out]

    features = []
    for i, det in enumerate(summary.get('detections', []), 1):
        x1, y1, x2, y2 = det['xyxy']
        clon, clat = to_lonlat(*pixel_to_crs(affine, (x1 + x2) / 2, (y1 + y2) / 2))
        props = {
            'id': i,
            'label': det.get('label', ''),
            'confidence': round(float(det['confidence']), 4),
            'source': det.get('source', ''),
            'pixel_xyxy': [round(v, 2) for v in det['xyxy']],
            'center': [round(clat, 8), round(clon, 8)],
        }
        if px_area:
            props['area_m2'] = round((x2 - x1) * (y2 - y1) * px_area, 1)
        features.append({'type': 'Feature', 'properties': props,
                         'geometry': {'type': 'Polygon', 'coordinates': ring(x1, y1, x2, y2)}})

    refs = []
    for x1, y1, x2, y2 in summary.get('reference_boxes') or []:
        refs.append({'type': 'Feature', 'properties': {'kind': 'reference'},
                     'geometry': {'type': 'Polygon', 'coordinates': ring(x1, y1, x2, y2)}})

    return {
        'type': 'FeatureCollection',
        'name': 'yoloe_building_detections',
        'metadata': {
            'model': summary.get('model'),
            'mode': summary.get('mode'),
            'classes': summary.get('classes'),
            'confidence_threshold': summary.get('confidence'),
            'count': len(features),
            'source_crs': f'EPSG:{epsg}',
            'georef_image': Path(georef_image).name,
            'image_size': list(size),
            'reference_boxes': refs,
            'note': summary.get('note', 'Unverified model predictions.'),
        },
        'features': features,
    }


def export(detections_json, georef_image=GEOREF_IMAGE, copy_to=LEAFLET_GEOJSON):
    detections_json = Path(detections_json)
    summary = json.loads(detections_json.read_text(encoding='utf-8'))
    gj = detections_to_geojson(summary, georef_image)
    out = detections_json.with_suffix('.geojson')
    out.write_text(json.dumps(gj, ensure_ascii=False, indent=1), encoding='utf-8')
    if copy_to:
        Path(copy_to).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(out, copy_to)
    return out


if __name__ == '__main__':
    p = argparse.ArgumentParser(description='detections.json (pixel) -> detections.geojson (WGS84)')
    p.add_argument('detections_json', type=Path)
    p.add_argument('--georef', type=Path, default=GEOREF_IMAGE,
                   help='GeoTIFF có georeference đúng, cùng kích thước pixel với ảnh đã nhận diện')
    p.add_argument('--no-copy', action='store_true', help='Không chép sang ../data/detections.geojson')
    a = p.parse_args()
    path = export(a.detections_json, a.georef, None if a.no_copy else LEAFLET_GEOJSON)
    print('Đã ghi', path, '' if a.no_copy else f'và {LEAFLET_GEOJSON}')
