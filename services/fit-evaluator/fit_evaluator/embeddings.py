"""Optional offline InsightFace backend, initialized once per server."""

import logging
import os
from pathlib import Path
from threading import Lock

import numpy as np
from PIL import Image

logger = logging.getLogger(__name__)


class FaceEmbeddings:
    def __init__(self, analysis):
        self.analysis = analysis
        self.lock = Lock()

    @classmethod
    def discover(cls) -> "FaceEmbeddings | None":
        try:
            root = Path(os.environ.get("FIT_EVALUATOR_INSIGHTFACE_ROOT", "~/.insightface")).expanduser()
            name = os.environ.get("FIT_EVALUATOR_INSIGHTFACE_MODEL", "buffalo_l")
            if Path(name).name != name or name in {"", ".", ".."}:
                return None
            model_dir = root / "models" / name
            # InsightFace may otherwise try to fetch model weights at startup.
            if not any(model_dir.glob("*.onnx")) and not (model_dir / "manifest.json").is_file():
                return None

            import onnxruntime
            from insightface.app import FaceAnalysis

            if "CPUExecutionProvider" not in onnxruntime.get_available_providers():
                return None
            analysis = FaceAnalysis(
                name=name,
                root=str(root.resolve()),
                allowed_modules=["detection", "recognition"],
                providers=["CPUExecutionProvider"],
            )
            if "recognition" not in analysis.models:
                return None
            analysis.prepare(ctx_id=-1, det_size=(640, 640))
            return cls(analysis)
        except ImportError:
            return None
        except Exception as error:
            logger.warning("Face embedding initialization failed (%s)", type(error).__name__)
            return None

    def extract(self, image: Image.Image, head_center_y: float) -> np.ndarray | None:
        image = image.copy()
        image.thumbnail((960, 960), Image.Resampling.LANCZOS)
        bgr = np.ascontiguousarray(np.asarray(image)[:, :, ::-1])
        try:
            with self.lock:
                faces = self.analysis.get(bgr)
            ranked = []
            for face in faces:
                x1, y1, x2, y2 = face.bbox
                x = (x1 + x2) / (2 * image.width)
                y = (y1 + y2) / (2 * image.height)
                if abs(x - 0.5) <= 0.32 and abs(y - head_center_y) <= 0.19:
                    ranked.append((abs(x - 0.5) + abs(y - head_center_y), face))
            if ranked:
                face = min(ranked, key=lambda item: item[0])[1]
                vector = np.asarray(face.embedding, dtype=np.float32).reshape(-1)
                norm = float(np.linalg.norm(vector))
                if np.isfinite(norm) and norm > 0:
                    return vector / norm
        except Exception as error:
            logger.debug("Face embedding extraction failed (%s)", type(error).__name__)
        return None
