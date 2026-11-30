"""Prepare the fixed Bellus visual-prompt model and image for GitHub Pages."""

import json
import math
import os
from pathlib import Path

import numpy as np
import torch
from PIL import Image

from bellus_detection import BELLUS_VISUAL_CONFIDENCE, IMAGE_PATH, MODEL, REFERENCE_BOXES
from georef import detections_to_geojson, read_georef


HERE = Path(__file__).resolve().parent
WEB_DATA = HERE.parent / 'data'
IMAGE_SIZE = 1024
MODEL_NAME = 'bellus-yoloe26s.onnx'
IMAGE_NAME = 'bellus-detection-input.png'


class BoundingBoxes(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, image):
        boxes, _ = self.model(image)
        return boxes[:, :5].transpose(1, 2)  # x1, y1, x2, y2, confidence


def main():
    cache = HERE / 'models' / 'cache'
    os.environ.setdefault('YOLO_CONFIG_DIR', str(cache / 'ultralytics'))
    from ultralytics import YOLOE

    with Image.open(IMAGE_PATH) as source:
        rgba = source.convert('RGBA')
    width, height = rgba.size
    scale = IMAGE_SIZE / max(width, height)
    input_width, input_height = (math.ceil(round(side * scale) / 32) * 32 for side in rgba.size)

    rgb = Image.new('RGB', rgba.size)
    rgb.paste(rgba, mask=rgba.getchannel('A'))
    model = YOLOE(str(HERE / 'models' / MODEL))
    # This binds the existing roof prompts using the same preprocessing as Python detection.
    model.predict(
        rgb, refer_image=rgb,
        visual_prompts={'bboxes': np.asarray(REFERENCE_BOXES), 'cls': np.zeros(len(REFERENCE_BOXES), dtype=int)},
        imgsz=IMAGE_SIZE, conf=BELLUS_VISUAL_CONFIDENCE, device='cpu', verbose=False,
    )

    network = model.model.eval().float().fuse(verbose=False)
    head = network.model[-1]
    if head.end2end:
        raise ValueError('Expected the YOLOE visual-prompt head to use raw box proposals.')
    head.fuse(network.pe)
    head.export = True
    head.format = 'onnx'
    head.dynamic = False
    head.xyxy = True
    wrapped = BoundingBoxes(network).requires_grad_(False)
    target = WEB_DATA / MODEL_NAME
    with torch.no_grad():
        torch.onnx.export(
            wrapped, torch.zeros(1, 3, input_height, input_width), str(target),
            input_names=['image'], output_names=['boxes'], opset_version=17, dynamo=False,
        )

    rgba.save(WEB_DATA / IMAGE_NAME)
    affine, epsg, _ = read_georef(IMAGE_PATH)
    reference_features = detections_to_geojson({'reference_boxes': REFERENCE_BOXES})['metadata']['reference_boxes']
    manifest = {
        'model': MODEL_NAME,
        'modelBytes': target.stat().st_size,
        'image': IMAGE_NAME,
        'inputSize': [input_width, input_height],
        'imageSize': [width, height],
        'affine': affine,
        'epsg': epsg,
        'sourceImage': IMAGE_PATH.name,
        'confidenceThreshold': BELLUS_VISUAL_CONFIDENCE,
        'referenceBoxes': reference_features,
    }
    (WEB_DATA / 'bellus-browser.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(f'Exported {target.name} ({target.stat().st_size / 1024**2:.1f} MiB) for {input_width}×{input_height} input.')


if __name__ == '__main__':
    main()
