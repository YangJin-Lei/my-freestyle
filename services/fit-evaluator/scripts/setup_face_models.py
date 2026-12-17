"""Check a local InsightFace model pack and optionally probe a test portrait."""

import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PIL import Image, ImageOps

from fit_evaluator.embeddings import FaceEmbeddings, model_location


def main() -> None:
    root, name = model_location()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=root)
    parser.add_argument("--model", default=name)
    parser.add_argument("--image", type=Path, help="Optional local portrait for a 512-feature inference check")
    args = parser.parse_args()
    root = args.root.expanduser().resolve()
    if Path(args.model).name != args.model or args.model in {"", ".", ".."}:
        parser.error("--model must be a local model directory name")
    model_dir = root / "models" / args.model
    backend = FaceEmbeddings.discover(root, args.model)
    report = {
        "modelDirectory": str(model_dir),
        "localOnnxFiles": sum(1 for _ in model_dir.rglob("*.onnx")),
        "faceEmbedding": backend is not None,
        "provider": backend.provider if backend is not None else None,
        "installGpu": "python -m pip install insightface onnxruntime-gpu",
        "installCpu": "python -m pip install insightface onnxruntime",
    }
    if args.image is not None and backend is not None:
        try:
            with Image.open(args.image) as image:
                detected = backend.detect(ImageOps.exif_transpose(image).convert("RGB"))
            report["probeFaceFound"] = detected is not None
            report["probeEmbeddingDimensions"] = (
                len(detected.embedding) if detected is not None and detected.embedding is not None else None
            )
            report["provider"] = backend.provider
        except OSError as error:
            parser.error(f"could not read the test portrait ({type(error).__name__})")
    if backend is None:
        report["nextStep"] = "Choose one runtime command and extract your model pack into modelDirectory."
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
