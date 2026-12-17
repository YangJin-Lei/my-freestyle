"""Offline InsightFace detection and 512-dimensional ArcFace embeddings."""

from collections.abc import Callable
from dataclasses import dataclass
import logging
import os
from pathlib import Path
from threading import Lock

import numpy as np
from PIL import Image

CPU = "CPUExecutionProvider"
CUDA = "CUDAExecutionProvider"
DETECTION_SIZE = (640, 640)
logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class FaceDetection:
    """Bounding box and landmarks in coordinates of the input image."""

    bbox: np.ndarray
    kps: np.ndarray | None
    embedding: np.ndarray | None


def model_location() -> tuple[Path, str]:
    root = Path(os.environ.get("FIT_EVALUATOR_INSIGHTFACE_ROOT", "~/.insightface")).expanduser()
    return root, os.environ.get("FIT_EVALUATOR_INSIGHTFACE_MODEL", "buffalo_l")


class FaceEmbeddings:
    def __init__(self, analysis, provider: str, cpu_factory: Callable | None = None):
        self.analysis = analysis
        self.provider = provider
        self.cpu_factory = cpu_factory
        self.lock = Lock()

    @classmethod
    def discover(cls, root: Path | None = None, name: str | None = None) -> "FaceEmbeddings | None":
        default_root, default_name = model_location()
        root = default_root if root is None else root
        name = default_name if name is None else name
        if Path(name).name != name or name in {"", ".", ".."}:
            return None
        model_dir = root / "models" / name
        # FaceAnalysis attempts to download packs when the local directory is missing.
        if not model_dir.is_dir() or not any(model_dir.rglob("*.onnx")):
            return None
        try:
            import onnxruntime
            from insightface.app import FaceAnalysis

            available = onnxruntime.get_available_providers()
        except ImportError:
            return None
        except Exception as error:
            logger.warning("Face runtime discovery failed (%s)", type(error).__name__)
            return None

        def prepare(provider: str):
            providers = [CUDA, CPU] if provider == CUDA and CPU in available else [provider]
            analysis = FaceAnalysis(
                name=name, root=str(root.resolve()),
                allowed_modules=["detection", "recognition"], providers=providers,
            )
            if not {"detection", "recognition"} <= analysis.models.keys():
                raise ValueError("The face model pack must include detection and recognition")
            analysis.prepare(ctx_id=0 if provider == CUDA else -1, det_size=DETECTION_SIZE)
            recognition = analysis.models["recognition"]
            shape = getattr(recognition, "output_shape", None)
            if shape and isinstance(shape[-1], int) and shape[-1] != 512:
                raise ValueError("ArcFace recognition must output 512 features")
            if provider == CUDA and any(
                CUDA not in model.session.get_providers()
                for model in (analysis.models["detection"], recognition)
            ):
                raise RuntimeError("The face model sessions did not activate CUDA")
            return analysis

        for provider in (CUDA, CPU):
            if provider not in available:
                continue
            try:
                factory = (lambda: prepare(CPU)) if provider == CUDA and CPU in available else None
                return cls(prepare(provider), provider, factory)
            except Exception as error:
                logger.warning("Face initialization on %s failed (%s)", provider, type(error).__name__)
        return None

    def _run(self, operation: Callable):
        with self.lock:
            try:
                return operation(self.analysis)
            except Exception:
                if self.cpu_factory is None:
                    raise
                factory, self.cpu_factory = self.cpu_factory, None
                self.analysis = factory()
                self.provider = CPU
                return operation(self.analysis)

    def warm_up(self) -> None:
        """Exercise both inference graphs without using any user images."""
        def infer(analysis):
            width, height = DETECTION_SIZE
            analysis.get(np.zeros((height, width, 3), dtype=np.uint8), max_num=8)
            # A blank detection input normally finds no face, so exercise the
            # recognition graph directly with its own aligned input size.
            recognition = analysis.models["recognition"]
            width, height = recognition.input_size
            embedding = np.asarray(recognition.get_feat(np.zeros((height, width, 3), dtype=np.uint8)))
            if embedding.size != 512 or not np.isfinite(embedding).all():
                raise ValueError("Invalid ArcFace warm-up output")

        self._run(infer)

    def detect(
        self, image: Image.Image, head_center_y: float | None = None, center_x: float = 0.5,
    ) -> FaceDetection | None:
        sample = image.copy()
        sample.thumbnail((960, 960), Image.Resampling.LANCZOS)
        bgr = np.ascontiguousarray(np.asarray(sample)[:, :, ::-1])
        try:
            ranked = []
            scale = np.array([image.width / sample.width, image.height / sample.height])
            for face in self._run(lambda analysis: analysis.get(bgr, max_num=8)):
                bbox = np.asarray(face.bbox, dtype=np.float64)
                if bbox.shape != (4,) or not np.isfinite(bbox).all():
                    continue
                x1, y1, x2, y2 = bbox
                area = (x2 - x1) * (y2 - y1) / (sample.width * sample.height)
                if x2 <= x1 or y2 <= y1:
                    continue
                x, y = (x1 + x2) / (2 * sample.width), (y1 + y2) / (2 * sample.height)
                distance = abs(x - center_x)
                if head_center_y is not None:
                    distance += 1.5 * abs(y - head_center_y)
                rank = distance - 0.18 * np.sqrt(area)
                if head_center_y is None:
                    rank = distance * 0.4 - np.sqrt(area)
                ranked.append((rank, face, bbox))
            if ranked:
                _, face, bbox = min(ranked, key=lambda item: item[0])
                kps = np.asarray(getattr(face, "kps", None), dtype=np.float64)
                kps = kps * scale if kps.shape == (5, 2) and np.isfinite(kps).all() else None
                vector = np.asarray(getattr(face, "embedding", None), dtype=np.float32).reshape(-1)
                norm = float(np.linalg.norm(vector))
                embedding = vector.astype(np.float64) / norm if vector.shape == (512,) and np.isfinite(norm) and norm > 0 else None
                if embedding is not None:
                    embedding /= np.linalg.norm(embedding)
                return FaceDetection(bbox * np.tile(scale, 2), kps, embedding)
        except Exception as error:
            logger.debug("Face extraction failed (%s)", type(error).__name__)
        return None

    def extract(self, image: Image.Image, head_center_y: float) -> np.ndarray | None:
        detection = self.detect(image, head_center_y)
        return detection.embedding if detection is not None else None
