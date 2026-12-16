import base64
from http.client import HTTPConnection
import io
import json
from threading import Thread
import unittest
from unittest.mock import Mock, patch

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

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
        backend.extract.side_effect = [np.array([1, 0]), np.array([0, 1])]
        result = score_candidates({
            "stage": "apparel",
            "subjectBase64": encode(self.original),
            "candidates": [candidate(0, self.original)],
        }, backend)
        self.assertEqual(result["scores"][0]["faceStability"], 0)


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
        cls.server = EvaluatorServer(("127.0.0.1", 0))
        cls.thread = Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.thread.join()
        cls.server.server_close()

    def request(self, method, path, payload=None, *, headers=None, raw=None):
        client = HTTPConnection(*self.server.server_address, timeout=5)
        try:
            body = raw if raw is not None else (json.dumps(payload) if payload is not None else None)
            client.request(method, path, body=body, headers=headers or {})
            response = client.getresponse()
            self.assertTrue(response.getheader("Content-Type").startswith("application/json"))
            return response.status, json.loads(response.read())
        finally:
            client.close()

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


if __name__ == "__main__":
    unittest.main()
