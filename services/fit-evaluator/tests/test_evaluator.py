import base64
from http.client import HTTPConnection
import io
import json
import math
from pathlib import Path
import sys
from threading import Thread
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from fit_evaluator.contact_sheet import OBSERVED_COLOR, TARGET_COLOR
from fit_evaluator.embeddings import CPU, CUDA, FaceDetection, FaceEmbeddings
from fit_evaluator.face_compare import compare_faces
from fit_evaluator.garment import COLOR_WEIGHTS, ColorPalette
from fit_evaluator.imaging import rgb_to_lab
from fit_evaluator.preferences import summarize_preferences
from fit_evaluator.scoring import score_candidates
from fit_evaluator.server import EvaluatorServer, MAX_BODY_BYTES


WIDTH, HEIGHT = 240, 360


def subject():
    rows, cols = np.indices((HEIGHT, WIDTH))
    wall = 173 + 13 * np.sin(cols / 22) + 8 * np.sin(rows / 18 + cols / 20)
    rgb = np.stack((wall, wall + 6, wall + 12), axis=-1).astype(np.uint8)
    image = Image.fromarray(rgb)
    draw = ImageDraw.Draw(image)
    draw.line((25, 0, 25, HEIGHT), fill=(116, 137, 146), width=3)
    draw.rectangle((199, 48, 222, 106), outline=(96, 112, 128), width=3)
    draw.line((0, 315, WIDTH, 315), fill=(132, 138, 148), width=4)
    draw.ellipse((96, 17, 144, 72), fill=(58, 32, 29))
    draw.ellipse((102, 27, 138, 71), fill=(206, 150, 115))
    draw.ellipse((107, 42, 113, 46), fill=(48, 28, 27))
    draw.ellipse((127, 42, 133, 46), fill=(48, 28, 27))
    draw.line((120, 46, 118, 54, 122, 55), fill=(154, 93, 70), width=2)
    draw.arc((111, 48, 129, 63), 15, 160, fill=(129, 68, 56), width=2)
    draw.rectangle((73, 72, 167, 186), fill=(52, 86, 126))
    draw.rectangle((83, 187, 115, 327), fill=(61, 68, 75))
    draw.rectangle((125, 187, 157, 327), fill=(65, 72, 78))
    draw.rectangle((78, 326, 116, 339), fill=(45, 40, 37))
    draw.rectangle((125, 326, 163, 339), fill=(45, 40, 37))
    return image


def encode(image, data_uri=False):
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return "data:image/png;base64," + encoded if data_uri else encoded


def recolor(original, bottom):
    image = original.copy()
    ImageDraw.Draw(image).rectangle((73, 72, 167, round(bottom * HEIGHT) - 1), fill=(153, 67, 51))
    return image


def ankle_shadow_candidates():
    original = subject()
    draw = ImageDraw.Draw(original)
    draw.rectangle((68, 72, 172, 340), fill=(175, 181, 187))
    draw.rectangle((74, 72, 165, 161), fill=(53, 58, 64))
    draw.rectangle((81, 162, 117, 320), fill=(66, 72, 54))
    draw.rectangle((123, 162, 158, 320), fill=(66, 72, 54))
    draw.rectangle((78, 318, 118, 338), fill=(225, 219, 208))
    draw.rectangle((122, 318, 162, 338), fill=(225, 219, 208))
    images = []
    for hem in (162, 184):
        image = original.copy()
        painter = ImageDraw.Draw(image)
        painter.rectangle((74, 72, 165, hem - 1), fill=(33, 64, 146))
        painter.rectangle((101, hem, 103, 250), fill=(78, 85, 65))
        painter.rectangle((85, 248, 115, 316), fill=(78, 85, 65))
        images.append(image)
    return original, *images


def catalog_garment(top, bottom=None):
    image = Image.new("RGB", (200, 200), (233, 233, 231))
    draw = ImageDraw.Draw(image)
    draw.rectangle((40, 25, 159, 174), fill=top)
    if bottom is not None:
        draw.rectangle((40, 104, 159, 174), fill=bottom)
    return image


def white_garments():
    original = subject()
    ImageDraw.Draw(original).rectangle((73, 72, 167, 186), fill=(236, 232, 229))
    # Add uniform lighting drift and a subtle smooth shadow over the torso.
    lit = np.asarray(original).astype(np.int16) + 3
    garments = []
    for bottom in (.52, .635):
        image = Image.fromarray(np.uint8(lit))
        ImageDraw.Draw(image).rectangle((73, 72, 167, round(bottom * HEIGHT) - 1), fill=(247, 244, 241))
        values = np.asarray(image).copy()
        values[105:145, 74:167] -= np.uint8(3)
        garments.append(Image.fromarray(values))
    return original, *garments


def candidate(index, image, **anchors):
    return {"variantIndex": index, "imageBase64": encode(image), **anchors}


def score(original, *candidates, stage="apparel"):
    payload = {"stage": stage, "candidates": list(candidates)}
    if original is not None:
        payload["subjectBase64"] = encode(original, data_uri=True)
    return score_candidates(payload)


class VisualScoringTests(unittest.TestCase):
    def setUp(self):
        self.original = subject()

    def test_identical_reference_is_stable(self):
        result = score(self.original, candidate(5, self.original))
        item = result["scores"][0]
        self.assertGreaterEqual(item["backgroundStability"], 95)
        self.assertGreaterEqual(item["faceStability"], 95)
        self.assertEqual(item["framingDriftPx"], 0)
        self.assertEqual(item["verdict"], "stable")
        self.assertNotIn("recommendedVariantIndex", result)

    def test_apparel_hem_and_unchanged_regions(self):
        anchors = {"anchorTopY": 0.20, "targetBottomY": 0.52}
        exact = candidate(7, recolor(self.original, 0.52), **anchors)
        long = candidate(3, recolor(self.original, 0.67), **anchors)
        result = score(self.original, exact, long)
        good, bad = result["scores"]
        self.assertGreaterEqual(good["backgroundStability"], 95)
        self.assertGreaterEqual(good["faceStability"], 95)
        self.assertGreaterEqual(good["garmentCoverageScore"], 95)
        self.assertGreater(good["garmentCoverageScore"] - bad["garmentCoverageScore"], 50)
        self.assertEqual(result["recommendedVariantIndex"], 7)

    def test_no_clear_hem_yields_neutral_metric(self):
        item = score(self.original, candidate(0, self.original, targetBottomY=0.52))["scores"][0]
        self.assertEqual(item["garmentCoverageScore"], 50)
        self.assertIn("garment_hem_change_not_detected", item["notes"])
        no_reference = score(None, candidate(0, self.original, targetBottomY=0.52))["scores"][0]
        outfit = score(self.original, candidate(0, self.original, targetBottomY=0.52), stage="outfit")["scores"][0]
        self.assertNotIn("garmentCoverageScore", no_reference)
        self.assertNotIn("garmentCoverageScore", outfit)

    def test_face_repaint_and_displacement_lose_ab(self):
        damaged = self.original.copy()
        painter = ImageDraw.Draw(damaged)
        painter.rectangle((88, 14, 150, 72), fill=(177, 179, 185))
        painter.ellipse((110, 25, 153, 73), fill=(119, 75, 68))
        for edit in (damaged, self.original.filter(ImageFilter.GaussianBlur(5))):
            with self.subTest(edit=edit):
                result = score(self.original, candidate(1, edit), candidate(0, self.original))
                weak, stable = result["scores"]
                self.assertLess(weak["faceStability"], 72)
                self.assertEqual(result["recommendedVariantIndex"], 0)
                self.assertEqual(stable["badge"], "objectively_stabler")

    def test_background_recolor_loses_ab(self):
        changed = self.original.copy()
        painter = ImageDraw.Draw(changed)
        painter.rectangle((0, 0, 71, HEIGHT), fill=(51, 92, 124))
        painter.rectangle((169, 0, WIDTH, HEIGHT), fill=(51, 92, 124))
        result = score(self.original, candidate(1, changed), candidate(0, self.original))
        self.assertLess(result["scores"][0]["backgroundStability"], 45)
        self.assertEqual(result["recommendedVariantIndex"], 0)
        self.assertEqual(result["scores"][1]["badge"], "objectively_stabler")

    def test_registration_reports_translation_in_source_pixels(self):
        shifted = Image.new("RGB", self.original.size, (177, 183, 189))
        shifted.paste(self.original, (9, -15))
        item = score(self.original, candidate(0, shifted))["scores"][0]
        self.assertAlmostEqual(item["framingDriftPx"], np.hypot(9, 15), delta=1.5)
        self.assertGreaterEqual(item["backgroundStability"], 90)
        self.assertIn("framing_translation_detected", item["notes"])

    def test_pose_allows_person_to_turn(self):
        turned = self.original.copy()
        region = (68, 12, 172, 344)
        turned.paste(self.original.crop(region).transpose(Image.Transpose.FLIP_LEFT_RIGHT), region[:2])
        item = score(self.original, candidate(0, turned), stage="pose")["scores"][0]
        self.assertGreaterEqual(item["backgroundStability"], 95)
        self.assertEqual(item["verdict"], "stable")

    def test_aspect_change_is_reported(self):
        wide = self.original.resize((300, HEIGHT))
        item = score(self.original, candidate(0, wide))["scores"][0]
        self.assertIn("aspect_ratio_changed", item["notes"])
        self.assertLess(item["overall"], 96)

    def test_exact_ab_threshold_and_two_candidate_limit(self):
        entries = [candidate(0, self.original), candidate(1, self.original), candidate(2, self.original)]
        scores = [{"variantIndex": i, "overall": rating} for i, rating in enumerate((80.1, 77.1, 74.1))]
        with patch("fit_evaluator.scoring._score_candidate", side_effect=scores):
            self.assertNotIn("recommendedVariantIndex", score(None, *entries))
        with patch("fit_evaluator.scoring._score_candidate", side_effect=scores[:2]):
            self.assertEqual(score(None, *entries[:2])["recommendedVariantIndex"], 0)
        scores[1]["overall"] = 77.2
        with patch("fit_evaluator.scoring._score_candidate", side_effect=scores[:2]):
            self.assertNotIn("recommendedVariantIndex", score(None, *entries[:2]))

    def test_optional_embedding_cosine_takes_precedence(self):
        backend = Mock()
        backend.detect.side_effect = [face_detection(1), face_detection(0)]
        result = score_candidates({
            "stage": "apparel",
            "subjectBase64": encode(self.original),
            "candidates": [candidate(0, self.original)],
        }, backend)
        item = result["scores"][0]
        self.assertEqual(item["faceStability"], 0)
        self.assertEqual(item["faceCosineSimilarity"], 0)
        self.assertEqual(item["faceEngine"], "arcface")

    def test_lab_hem_handles_light_garments_and_65cm_vs_76cm(self):
        original, short, long = white_garments()
        target_65 = .52
        target_76 = target_65 + .115 / 11 * (76 - 65)
        a = candidate(0, short, anchorTopY=.20, targetBottomY=target_65)
        b = candidate(1, long, anchorTopY=.20, targetBottomY=target_76)
        result = score(original, b, a)
        observed_long, observed_short = result["scores"]
        self.assertAlmostEqual(observed_short["observedBottomY"], .52, delta=.012)
        self.assertAlmostEqual(observed_long["observedBottomY"], .635, delta=.012)
        self.assertGreaterEqual(observed_short["garmentCoverageScore"], 95)
        comparison = result["hemDeltaComparison"]
        self.assertEqual(comparison["targetDeltaNorm"], .115)
        self.assertAlmostEqual(comparison["observedDeltaNorm"], .115, delta=.015)
        self.assertTrue(comparison["directionMatched"])
        self.assertGreaterEqual(comparison["accuracyScore"], 95)

    def test_hem_delta_rejects_wrong_direction_and_wrong_amplitude(self):
        original, short, long = white_garments()
        a = candidate(0, long, targetBottomY=.52)
        b = candidate(1, short, targetBottomY=.635)
        reversed_result = score(original, a, b)["hemDeltaComparison"]
        self.assertFalse(reversed_result["directionMatched"])
        self.assertLess(reversed_result["accuracyScore"], 5)
        barely_longer = recolor(original, .535)
        result = score(
            original, candidate(0, recolor(original, .52), targetBottomY=.52),
            candidate(1, barely_longer, targetBottomY=.635),
        )["hemDeltaComparison"]
        self.assertTrue(result["directionMatched"])
        self.assertLess(result["accuracyScore"], 20)

    def test_weak_pants_shadow_bridge_cannot_pull_hem_to_ankle(self):
        original, short, long = ankle_shadow_candidates()
        targets = (162 / HEIGHT, 184 / HEIGHT)
        payload = {
            "stage": "apparel", "subjectBase64": encode(original),
            "candidates": [
                candidate(0, short, anchorTopY=.20, targetBottomY=targets[0]),
                candidate(1, long, anchorTopY=.20, targetBottomY=targets[1]),
            ],
        }
        guide = encode(catalog_garment((33, 64, 146)), data_uri=True)
        for name, params in (
            ("diff_profile", payload),
            ("garment_guided", {**payload, "garmentBase64": guide}),
        ):
            with self.subTest(method=name):
                result = score_candidates(params)
                for item, target in zip(result["scores"], targets):
                    self.assertAlmostEqual(item["observedBottomY"], target, delta=2 / HEIGHT)
                    self.assertIn(f"garment_hem_method:{name}", item["notes"])
                comparison = result["hemDeltaComparison"]
                self.assertTrue(comparison["directionMatched"])
                self.assertAlmostEqual(comparison["observedDeltaNorm"], targets[1] - targets[0], delta=.006)
                self.assertGreaterEqual(comparison["accuracyScore"], 98)

    def test_color_guided_jacket_rejects_unchanged_similar_trousers(self):
        original, _, _ = ankle_shadow_candidates()
        for olive, method in (((73, 71, 55), "garment_guided"), ((79, 75, 53), "diff_profile")):
            with self.subTest(method=method):
                edited = original.copy()
                ImageDraw.Draw(edited).rectangle((74, 72, 165, 161), fill=olive)
                payload = {
                    "stage": "apparel", "subjectBase64": encode(original),
                    "garmentBase64": encode(catalog_garment(olive)),
                    # An inaccurate target near the ankle must not influence selection.
                    "candidates": [candidate(0, edited, anchorTopY=.20, targetBottomY=.88)],
                }
                result = score_candidates(payload)["scores"][0]
                self.assertAlmostEqual(result["observedBottomY"], .45, delta=.01)
                self.assertIn("hem_gate:unchanged_lower_garment", result["notes"])
                self.assertIn(f"garment_hem_method:{method}", result["notes"])
                self.assertEqual("hem_fallback:unchanged_lower_garment" in result["notes"], method == "diff_profile")

    def test_dark_knee_length_coat_is_measured_without_a_hip_cutoff(self):
        original, _, _ = ankle_shadow_candidates()
        navy = (21, 30, 53)
        edited = original.copy()
        ImageDraw.Draw(edited).rectangle((74, 72, 165, 261), fill=navy)
        payload = {
            "stage": "apparel", "subjectBase64": encode(original),
            "candidates": [candidate(0, edited, anchorTopY=.20, targetBottomY=.76)],
        }
        for item in (payload, {**payload, "garmentBase64": encode(catalog_garment(navy))}):
            with self.subTest(guided="garmentBase64" in item):
                result = score_candidates(item)["scores"][0]
                self.assertAlmostEqual(result["observedBottomY"], 262 / HEIGHT, delta=.01)
                self.assertNotIn("hem_fallback:unchanged_lower_garment", result["notes"])

    def test_static_background_palette_mode_is_dropped_without_losing_the_coat(self):
        colors = rgb_to_lab(np.array([[.81, .82, .83], [.08, .12, .21]], dtype=np.float32)) * COLOR_WEIGHTS
        palette = ColorPalette(colors, np.array([17., 17.]))
        filtered = palette.without_background(np.repeat(colors[:1], 100, axis=0))
        np.testing.assert_array_equal(filtered.centers, colors[1:])
        self.assertIsNone(ColorPalette(colors[:1], np.array([17.])).without_background(colors[:1]))

    def test_same_color_two_tone_garment_is_measured_with_candidate_override(self):
        original, _, _ = ankle_shadow_candidates()
        first, second = (33, 64, 146), (204, 140, 43)
        painter = ImageDraw.Draw(original)
        painter.rectangle((74, 72, 165, 120), fill=first)
        painter.rectangle((74, 121, 165, 161), fill=second)
        payload = {
            "stage": "apparel", "subjectBase64": encode(original),
            "candidates": [candidate(0, original, anchorTopY=.20, targetBottomY=.45)],
        }
        self.assertIsNone(score_candidates(payload)["scores"][0]["observedBottomY"])
        payload["garmentBase64"] = encode(catalog_garment((15, 202, 86)))
        payload["candidates"][0]["garmentBase64"] = encode(catalog_garment(first, second))
        item = score_candidates(payload)["scores"][0]
        self.assertAlmostEqual(item["observedBottomY"], .45, delta=2 / HEIGHT)
        self.assertIn("garment_hem_method:garment_guided", item["notes"])

    def test_light_catalog_garment_provides_foreground_cue(self):
        original, _, _ = ankle_shadow_candidates()
        pale = (248, 244, 239)
        ImageDraw.Draw(original).rectangle((74, 72, 165, 161), fill=pale)
        item = score_candidates({
            "stage": "apparel", "subjectBase64": encode(original),
            "garmentBase64": encode(catalog_garment(pale)),
            "candidates": [candidate(0, original, anchorTopY=.20, targetBottomY=.45)],
        })["scores"][0]
        self.assertAlmostEqual(item["observedBottomY"], .45, delta=2 / HEIGHT)
        self.assertIn("garment_hem_method:garment_guided", item["notes"])

    def test_hem_delta_at_threshold_reports_missing_observation(self):
        original = self.original
        result = score(
            original, candidate(0, original, targetBottomY=.50), candidate(1, original, targetBottomY=.52),
        )
        self.assertIsNone(result["scores"][0]["observedBottomY"])
        self.assertEqual(result["hemDeltaComparison"], {
            "targetDeltaNorm": .02, "observedDeltaNorm": None, "directionMatched": None, "accuracyScore": None,
        })
        self.assertNotIn("hemDeltaComparison", score(
            original, candidate(0, original, targetBottomY=.50), candidate(1, original, targetBottomY=.519),
        ))

    def test_upper_garment_parser_hook_and_fallback(self):
        def upper_mask(rgb):
            mask = np.zeros(rgb.shape[:2], dtype=bool)
            mask[72:187, 73:168] = True
            return mask

        original = self.original
        request = {
            "stage": "apparel", "subjectBase64": encode(original),
            "candidates": [candidate(0, original, targetBottomY=.52)],
        }
        parser = Mock()
        parser.upper_garment_mask.side_effect = upper_mask
        self.assertAlmostEqual(
            score_candidates(request, upper_body_parser=parser)["scores"][0]["observedBottomY"], .52, delta=.012,
        )
        parser.upper_garment_mask.side_effect = RuntimeError("model unavailable")
        result = score_candidates(request, upper_body_parser=parser)["scores"][0]
        self.assertIn("garment_parser_unavailable", result["notes"])
        self.assertIsNone(result["observedBottomY"])


def face_detection(cosine, shift=(0, 0)):
    vector = np.zeros(512)
    vector[:2] = (cosine, math.sqrt(max(0, 1 - cosine**2)))
    box = np.array([96, 18, 144, 72]) + np.tile(shift, 2)
    landmarks = np.array([[110, 44], [130, 44], [120, 54], [113, 60], [126, 60]]) + shift
    return FaceDetection(box, landmarks, vector)


class FaceCompareTests(unittest.TestCase):
    def test_portrait_crops_and_fallback_metrics(self):
        original = subject()
        blur_face = original.copy()
        box = (92, 14, 150, 72)
        blur_face.paste(original.crop(box).filter(ImageFilter.GaussianBlur(5)), box[:2])
        result = compare_faces({
            "subjectBase64": encode(original, data_uri=True), "headTopY": .045, "returnCrops": True,
            "candidates": [candidate(0, original), candidate(1, blur_face)],
        })
        good, bad = result["candidates"]
        self.assertEqual((good["faceEngine"], good["verdict"], good["faceScore"]), ("fallback", "pass", 100))
        self.assertEqual(good["landmarkDriftNorm"], 0)
        self.assertEqual(good["toneShiftLab"], 0)
        self.assertEqual(good["sharpnessRatio"], 1)
        self.assertNotIn("cosineSimilarity", good)
        self.assertLess(bad["faceScore"], 60)
        self.assertEqual(bad["verdict"], "fail")
        self.assertLess(bad["sharpnessRatio"], .60)
        self.assertIn("face_blur_or_oversharpen", bad["warnings"])
        crops = [result["subjectCropBase64"], good["alignedCropBase64"], bad["alignedCropBase64"]]
        for encoded in crops:
            with Image.open(io.BytesIO(base64.b64decode(encoded))) as crop:
                self.assertEqual((crop.size, crop.format), ((256, 256), "PNG"))

    def test_warm_skin_tone_change_is_measured(self):
        original = subject()
        changed = np.asarray(original).copy()
        red, green = changed[..., 0], changed[..., 1]
        skin = (red > 140) & (green < 161) & (np.indices(red.shape)[0] < 72)
        changed[skin] = (236, 187, 97)
        result = compare_faces({
            "subjectBase64": encode(original), "candidates": [candidate(0, Image.fromarray(changed))],
        })
        item = result["candidates"][0]
        self.assertGreaterEqual(item["toneShiftLab"], 12)
        self.assertIn("face_tone_shift", item["warnings"])
        self.assertNotIn("subjectCropBase64", result)
        self.assertNotIn("alignedCropBase64", item)

    def test_arcface_thresholds_and_translation_invariant_landmarks(self):
        original = subject()
        backend = Mock()
        cases = ((1.0, "pass"), (.65, "pass"), (.649999, "warn"), (.50, "warn"), (.499999, "fail"), (-1.0, "fail"))
        backend.detect.side_effect = [face_detection(1)] + [face_detection(cos, (8, 5)) for cos, _ in cases]
        result = compare_faces({
            "subjectBase64": encode(original), "candidates": [candidate(i, original) for i in range(len(cases))],
        }, backend)
        for item, (cosine, verdict) in zip(result["candidates"], cases):
            with self.subTest(cosine=cosine):
                self.assertEqual(item["faceEngine"], "arcface")
                self.assertAlmostEqual(item["cosineSimilarity"], cosine, places=9)
                self.assertEqual(item["verdict"], verdict)
                self.assertEqual(item["landmarkDriftNorm"], 0)
                self.assertEqual("face_identity_drift" in item["warnings"], verdict != "pass")

    def test_one_missing_embedding_uses_local_fallback(self):
        image = subject()
        backend = Mock()
        backend.detect.side_effect = [face_detection(1), None]
        result = compare_faces({
            "subjectBase64": encode(image), "candidates": [candidate(0, image)],
        }, backend)["candidates"][0]
        self.assertEqual(result["faceEngine"], "fallback")
        self.assertNotIn("cosineSimilarity", result)

    def test_blank_identical_images_provide_no_face_evidence(self):
        image = Image.new("RGB", (100, 150), (190, 150, 124))
        result = compare_faces({
            "subjectBase64": encode(image), "candidates": [candidate(0, image)],
        })["candidates"][0]
        self.assertEqual(result["verdict"], "fail")
        self.assertIn("face_region_unresolved", result["warnings"])


class EmbeddingsTests(unittest.TestCase):
    def test_cuda_initialization_falls_back_to_cpu(self):
        analysis = Mock(models={
            "detection": Mock(), "recognition": Mock(output_shape=("N", 512)),
        })
        factory = Mock(side_effect=[OSError("CUDA libraries unavailable"), analysis])
        modules = {
            "onnxruntime": SimpleNamespace(get_available_providers=lambda: [CPU, CUDA]),
            "insightface.app": SimpleNamespace(FaceAnalysis=factory),
        }
        with patch.dict(sys.modules, modules), patch.object(Path, "is_dir", return_value=True), patch.object(
            Path, "rglob", return_value=iter([Path("local-model.onnx")]),
        ), self.assertLogs("fit_evaluator.embeddings", level="WARNING"):
            backend = FaceEmbeddings.discover(Path("local"), "buffalo_l")
        self.assertEqual([call.kwargs["providers"] for call in factory.call_args_list], [[CUDA, CPU], [CPU]])
        self.assertEqual(backend.provider, CPU)
        self.assertEqual(analysis.prepare.call_args.kwargs["ctx_id"], -1)

    def test_runtime_failure_retries_on_cpu_and_extracts_face_geometry(self):
        cuda = Mock()
        cuda.get.side_effect = RuntimeError("device failed")
        cpu = Mock()
        detected = face_detection(1)
        cpu.get.return_value = [SimpleNamespace(bbox=detected.bbox, kps=detected.kps, embedding=detected.embedding * 3)]
        backend = FaceEmbeddings(cuda, CUDA, Mock(return_value=cpu))
        face = backend.detect(subject())
        self.assertEqual(backend.provider, CPU)
        np.testing.assert_array_equal(face.bbox, detected.bbox)
        np.testing.assert_array_equal(face.kps, detected.kps)
        self.assertEqual(face.embedding.shape, (512,))
        self.assertAlmostEqual(np.linalg.norm(face.embedding), 1)


    def test_warmup_runs_detector_and_recognizer_and_can_fall_back_to_cpu(self):
        cuda = Mock()
        cuda.get.side_effect = RuntimeError("GPU inference failure")
        recognizer = Mock(input_size=(112, 112))
        recognizer.get_feat.return_value = np.zeros((1, 512))
        cpu = Mock(models={"recognition": recognizer})
        backend = FaceEmbeddings(cuda, CUDA, Mock(return_value=cpu))
        backend.warm_up()
        self.assertEqual(backend.provider, CPU)
        self.assertEqual(cpu.get.call_args.args[0].shape, (640, 640, 3))
        self.assertEqual(recognizer.get_feat.call_args.args[0].shape, (112, 112, 3))
        self.assertEqual(recognizer.get_feat.call_args.args[0].dtype, np.uint8)


class StartupTests(unittest.TestCase):
    def test_optional_warmup_runs_once_before_listen(self):
        backend = Mock(provider=CPU)
        events = Mock()
        events.attach_mock(backend.warm_up, "warmup")
        with patch("fit_evaluator.server.FaceEmbeddings.discover", return_value=backend), patch.object(
            EvaluatorServer, "server_activate", side_effect=events.activate,
        ):
            with EvaluatorServer(("127.0.0.1", 0)) as enabled:
                self.assertIs(enabled.embeddings, backend)
            with EvaluatorServer(("127.0.0.1", 0), warmup_face=False) as disabled:
                self.assertIs(disabled.embeddings, backend)
        self.assertEqual([event[0] for event in events.mock_calls], ["warmup", "activate", "activate"])

    def test_warmup_failure_keeps_image_fallback_available(self):
        backend = Mock()
        backend.warm_up.side_effect = RuntimeError("Unsupported model")
        with patch("fit_evaluator.server.FaceEmbeddings.discover", return_value=backend), self.assertLogs(
            "fit_evaluator.server", level="WARNING",
        ):
            with EvaluatorServer(("127.0.0.1", 0)) as server:
                self.assertIsNone(server.embeddings)


class PreferenceTests(unittest.TestCase):
    def test_sparse_history_suppresses_prompt(self):
        record = {"stage": "apparel", "fit": "relaxed", "reasons": ["better_fit"]}
        sparse = summarize_preferences({"records": [record]})
        sustained = summarize_preferences({"records": [record] * 4})
        self.assertNotIn("promptHint", sparse)
        self.assertGreater(sustained["chestEaseBiasCm"], sparse["chestEaseBiasCm"])

    def test_repeated_relaxed_coat_preference(self):
        record = {
            "stage": "apparel", "category": "coat", "fit": "relaxed", "selectedSize": "M",
            "garmentChestCm": 112, "garmentLengthCm": 73, "complexity": "medium",
            "reasons": ["better_fit", "better_fit", "accurate_length"],
        }
        profile = summarize_preferences({"category": "coat", "records": [record] * 4})
        self.assertEqual(profile["totalSelections"], 4)
        self.assertEqual(profile["preferredFit"], "relaxed")
        self.assertEqual(profile["preferredComplexity"], "medium")
        self.assertEqual(profile["source"], "python_evaluator")
        self.assertGreater(profile["chestEaseBiasCm"], 0)
        self.assertLessEqual(profile["chestEaseBiasCm"], 8)
        self.assertIn("relaxed drape", profile["promptHint"])
        self.assertIn({"code": "better_fit", "count": 4}, profile["topReasons"])
        self.assertIn("宽松", profile["summaryZh"])

    def test_recency_and_category_are_weights(self):
        day = 86_400
        now = 1_800_000_000
        old = {"stage": "apparel", "category": "shirt", "fit": "slim", "complexity": "high",
               "reasons": ["better_fit"], "createdAt": (now - 240 * day) * 1000}
        recent = {"stage": "apparel", "category": "coat", "fit": "relaxed", "complexity": "low",
                  "reasons": ["better_texture"], "createdAt": now * 1000}
        payload = {"records": [old] * 5 + [recent], "category": "coat"}
        weighted = summarize_preferences(payload)
        self.assertEqual(weighted["totalSelections"], 6)
        self.assertEqual(weighted["preferredFit"], "relaxed")
        self.assertEqual(weighted["preferredComplexity"], "low")
        self.assertEqual(weighted["topReasons"][0], {"code": "better_texture", "count": 1})
        self.assertEqual(weighted, summarize_preferences({**payload, "records": list(reversed(payload["records"]))}))
        coat = {**recent, "createdAt": now}
        shirt = {**old, "createdAt": now}
        self.assertEqual(summarize_preferences({"records": [coat, shirt], "category": "shirt"})["preferredFit"], "slim")
        self.assertEqual(summarize_preferences({"records": [coat, shirt], "category": "coat"})["preferredFit"], "relaxed")

    def test_length_compares_comparable_selected_garments(self):
        record = {"stage": "apparel", "category": "coat", "selectedSize": "M", "reasons": ["accurate_length"]}
        records = [{**record, "garmentLengthCm": size} for size in (60, 60, 70)]
        profile = summarize_preferences({"records": records})
        self.assertGreater(profile["lengthBiasCm"], 0)
        self.assertLessEqual(profile["lengthBiasCm"], 5)
        self.assertEqual(summarize_preferences({"records": [records[-1]]})["lengthBiasCm"], 0)


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch("fit_evaluator.server.FaceEmbeddings.discover", return_value=None):
            cls.server = EvaluatorServer(("127.0.0.1", 0))
        cls.thread = Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.thread.join()
        cls.server.server_close()

    def request(self, method, path, payload=None, *, headers=None, raw=None, content_type="application/json"):
        client = HTTPConnection(*self.server.server_address, timeout=5)
        try:
            body = raw if raw is not None else (json.dumps(payload) if payload is not None else None)
            client.request(method, path, body=body, headers=headers or {})
            response = client.getresponse()
            self.assertTrue(response.getheader("Content-Type").startswith(content_type))
            data = response.read()
            return response.status, json.loads(data) if content_type == "application/json" else data
        finally:
            client.close()

    def test_visual_guide_aligns_cutout_and_preserves_face_and_feet(self):
        original = subject()
        anchor = {"topY": .21, "bottomY": .61, "leftX": .28, "rightX": .72}
        for backdrop in [(248, 249, 250, 255), (0, 0, 0, 0)]:
            with self.subTest(backdrop=backdrop):
                garment = Image.new("RGBA", (100, 100), backdrop)
                ImageDraw.Draw(garment).polygon(
                    [(30, 15), (70, 15), (90, 38), (75, 52), (70, 40), (70, 85),
                     (30, 85), (30, 40), (25, 52), (10, 38)],
                    fill=(205, 63, 22, 255),
                )
                status, data = self.request("POST", "/v1/guide/compose", {
                    "subjectBase64": encode(original), "garmentBase64": encode(garment), "anchor": anchor,
                })
                self.assertEqual(status, 200, data.keys())
                self.assertEqual((data["mime"], data["width"], data["height"]), ("image/png", WIDTH, HEIGHT))
                with Image.open(io.BytesIO(base64.b64decode(data["imageBase64"]))) as png:
                    changed = np.any(np.asarray(png) != np.asarray(original), axis=2)
                rows, cols = np.where(changed)
                self.assertLessEqual(abs(rows.max() + 1 - round(anchor["bottomY"] * HEIGHT)), 2)
                left, top = round(.28 * WIDTH), round(.21 * HEIGHT)
                self.assertGreaterEqual(cols.min(), left)
                self.assertFalse(changed[:top].any())
                self.assertFalse(changed[326:].any())
                self.assertFalse(changed[top, left])

    def test_visual_guide_rejects_invalid_anchors(self):
        status, _ = self.request("POST", "/v1/guide/compose", {
            "anchor": {"topY": .7, "bottomY": .2, "leftX": .1, "rightX": .9},
        })
        self.assertEqual(status, 400)

    def test_visual_guide_preserves_pale_tee_folds_and_excludes_cast_shadow(self):
        original = Image.new("RGB", (240, 360), (26, 48, 70))
        garment = Image.new("RGB", (128, 128), (216, 216, 216))
        draw = ImageDraw.Draw(garment)
        draw.rectangle((32, 101, 96, 108), fill=(194, 194, 194))
        draw.polygon([(33, 20), (94, 20), (113, 40), (99, 60), (94, 50),
                      (94, 100), (33, 100), (33, 50), (26, 60), (14, 40)], fill=(231, 231, 231))
        draw.rectangle((36, 61, 57, 85), fill=(211, 211, 211))
        status, data = self.request("POST", "/v1/guide/compose", {
            "subjectBase64": encode(original), "garmentBase64": encode(garment),
            "anchor": {"leftX": .25, "rightX": .75, "topY": .2, "bottomY": .6},
        })
        self.assertEqual(status, 200)
        with Image.open(io.BytesIO(base64.b64decode(data["imageBase64"]))) as png:
            self.assertGreater(png.getpixel((94, 168))[0], 180)
            self.assertGreater(png.getpixel((120, 215))[0], 210)
            self.assertEqual(png.getpixel((120, 216)), (26, 48, 70))

    def test_all_http_contracts(self):
        status, health = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(health, {"ok": True, "engine": "fit-evaluator", "capabilities": {
            "pillow": True, "numpy": True, "faceEmbedding": self.server.embeddings is not None,
        }})
        original = subject()
        status, result = self.request("POST", "/v1/score/candidates", {
            "stage": "apparel", "subjectBase64": encode(original, data_uri=True),
            "candidates": [candidate(0, original)],
        })
        self.assertEqual(status, 200)
        self.assertEqual(result["scores"][0]["verdict"], "stable")
        status, profile = self.request("POST", "/v1/preferences/summarize", {"records": []})
        self.assertEqual(status, 200)
        self.assertEqual(profile["totalSelections"], 0)
        self.assertEqual(profile["source"], "python_evaluator")

    def test_http_rejects_invalid_requests_and_oversized_length(self):
        route = "/v1/score/candidates"
        status, error = self.request("POST", route, headers={"Content-Length": str(MAX_BODY_BYTES + 1)})
        self.assertEqual((status, error["error"]["code"]), (413, "body_too_large"))
        status, error = self.request("POST", route, raw=b'{"stage":NaN}')
        self.assertEqual((status, error["error"]["code"]), (400, "invalid_json"))
        status, error = self.request("POST", route, {
            "stage": "apparel", "candidates": [{"variantIndex": 0, "imageBase64": "invalid-encoded-photo"}],
        })
        self.assertEqual((status, error["error"]["code"]), (400, "invalid_request"))
        self.assertNotIn("invalid-encoded-photo", str(error))

    def test_face_comparison_http(self):
        original = subject()
        status, response = self.request("POST", "/v1/face/compare", {
            "subjectBase64": encode(original), "returnCrops": True,
            "candidates": [candidate(3, original)],
        })
        self.assertEqual(status, 200)
        self.assertIn("subjectCropBase64", response)
        face = response["candidates"][0]
        self.assertEqual((face["variantIndex"], face["verdict"], face["faceEngine"]), (3, "pass", "fallback"))
        self.assertIn("alignedCropBase64", face)

    def test_score_http_accepts_garment_fields_and_rejects_invalid_input(self):
        original, short, long = ankle_shadow_candidates()
        guide = encode(catalog_garment((33, 64, 146)))
        body = {
            "stage": "apparel", "subjectBase64": encode(original), "garmentBase64": guide,
            "candidates": [candidate(0, short), candidate(1, long, garmentBase64=guide)],
        }
        route = "/v1/score/candidates"
        status, response = self.request("POST", route, body)
        self.assertEqual(status, 200)
        self.assertTrue(all("garment_hem_method:garment_guided" in row["notes"] for row in response["scores"]))
        for malformed, field in (
            ({**body, "garmentBase64": []}, "garmentBase64"),
            ({**body, "candidates": [candidate(0, short, garmentBase64="invalid!")]}, "candidates[].garmentBase64"),
        ):
            with self.subTest(field=field):
                status, error = self.request("POST", route, malformed)
                self.assertEqual(status, 400)
                self.assertEqual(error["error"]["code"], "invalid_request")
                self.assertIn(field, error["error"]["message"])

    def test_contact_sheet_http_outputs_annotated_high_resolution_png(self):
        original, short, long = white_garments()
        garment = Image.new("RGB", (120, 160), (233, 229, 224))
        status, output = self.request("POST", "/v1/eval/contact-sheet", {
            "subjectBase64": encode(original), "garmentBase64": encode(garment),
            "candidates": [
                candidate(0, short, targetBottomY=.50), candidate(1, long, targetBottomY=.635),
            ],
        }, content_type="image/png")
        self.assertEqual(status, 200)
        with Image.open(io.BytesIO(output)) as png:
            self.assertEqual(png.format, "PNG")
            self.assertGreaterEqual(png.width, 2400)
            self.assertGreaterEqual(png.height, 1200)
            rgb = np.asarray(png)
            for color in (TARGET_COLOR, OBSERVED_COLOR):
                expected = list(bytes.fromhex(color[1:]))
                self.assertGreater(int(np.count_nonzero(np.all(rgb == expected, axis=-1))), 350)

    def test_contact_sheet_requires_subject_and_returns_json_error(self):
        status, body = self.request("POST", "/v1/eval/contact-sheet", {
            "candidates": [candidate(0, subject())],
        })
        self.assertEqual(status, 400)
        self.assertEqual(body["error"]["code"], "invalid_request")


if __name__ == "__main__":
    unittest.main()
