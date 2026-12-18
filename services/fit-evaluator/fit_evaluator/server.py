"""Local threaded HTTP service for the try-on fit evaluator."""

import argparse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
from time import perf_counter

from .embeddings import FaceEmbeddings
from .contact_sheet import render_contact_sheet
from .face_compare import compare_faces
from .garment import UpperGarmentParser
from .guide import compose_visual_guide
from .preferences import summarize_preferences
from .scoring import score_candidates
from .validation import InputError

MAX_BODY_BYTES = 32 * 1024 * 1024
POST_ROUTES = {"/v1/score/candidates", "/v1/preferences/summarize", "/v1/face/compare", "/v1/eval/contact-sheet", "/v1/guide/compose"}
logger = logging.getLogger(__name__)


def _reject_constant(_name: str):
    raise ValueError("non-finite JSON constant")


class EvaluatorServer(ThreadingHTTPServer):
    def __init__(
        self, address: tuple[str, int], *, upper_body_parser: UpperGarmentParser | None = None,
        warmup_face: bool = True,
    ):
        super().__init__(address, EvaluatorHandler, bind_and_activate=False)
        try:
            self.server_bind()
            self._initialize(warmup_face)
            self.server_activate()
        except BaseException:
            self.server_close()
            raise
        self.upper_body_parser = upper_body_parser

    def _initialize(self, warmup_face: bool) -> None:
        self.embeddings = FaceEmbeddings.discover()
        if self.embeddings is not None and warmup_face:
            start = perf_counter()
            try:
                self.embeddings.warm_up()
            except Exception as error:
                logger.warning("Face warm-up failed (%s); using image fallback", type(error).__name__)
                self.embeddings = None
            else:
                logger.info("Face warm-up completed on %s in %.2fs", self.embeddings.provider, perf_counter() - start)


class EvaluatorHandler(BaseHTTPRequestHandler):
    server: EvaluatorServer
    timeout = 15

    def log_message(self, _format, *args):
        # BaseHTTPRequestHandler normally logs the client-controlled request line.
        pass

    def _json(self, status: HTTPStatus, response: dict, *, allow: str | None = None):
        data = json.dumps(response, allow_nan=False).encode("utf-8")
        self._send(status, data, "application/json; charset=utf-8", allow=allow)

    def _send(self, status: HTTPStatus, data: bytes, content_type: str, *, allow: str | None = None):
        self.send_response(status)
        if allow:
            self.send_header("Allow", allow)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _error(self, status: HTTPStatus, code: str, message: str):
        self._json(status, {"error": {"code": code, "message": message}})

    def send_error(self, code, message=None, explain=None):
        # The base parser calls this for unsupported methods and malformed HTTP.
        self.close_connection = True
        self._error(HTTPStatus(code), "http_error", HTTPStatus(code).phrase)

    def _method_not_allowed(self, allowed: str):
        self._json(HTTPStatus.METHOD_NOT_ALLOWED, {
            "error": {"code": "method_not_allowed", "message": "Method not allowed"},
        }, allow=allowed)

    def do_GET(self):
        path = self.path.partition("?")[0]
        if path == "/health":
            self._json(HTTPStatus.OK, {
                "ok": True,
                "engine": "fit-evaluator",
                "capabilities": {"pillow": True, "numpy": True, "faceEmbedding": self.server.embeddings is not None},
            })
        elif path in POST_ROUTES:
            self._method_not_allowed("POST")
        else:
            self._error(HTTPStatus.NOT_FOUND, "not_found", "Unknown endpoint")

    def do_POST(self):
        path = self.path.partition("?")[0]
        if path == "/health":
            self._method_not_allowed("GET")
            return
        if path not in POST_ROUTES:
            self._error(HTTPStatus.NOT_FOUND, "not_found", "Unknown endpoint")
            return
        lengths = self.headers.get_all("Content-Length", [])
        if self.headers.get("Transfer-Encoding") is not None:
            self._error(HTTPStatus.BAD_REQUEST, "invalid_content_length", "Use a fixed Content-Length")
            return
        if not lengths:
            self._error(HTTPStatus.LENGTH_REQUIRED, "length_required", "Content-Length is required")
            return
        if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
            self._error(HTTPStatus.BAD_REQUEST, "invalid_content_length", "Invalid Content-Length")
            return
        digits = lengths[0].lstrip("0") or "0"
        if len(digits) > len(str(MAX_BODY_BYTES)) or int(digits) > MAX_BODY_BYTES:
            self._error(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "body_too_large", "Request body exceeds 32 MiB")
            return
        length = int(digits)
        try:
            data = self.rfile.read(length)
        except TimeoutError:
            self._error(HTTPStatus.REQUEST_TIMEOUT, "request_timeout", "Request body read timed out")
            return
        try:
            if len(data) != length:
                raise ValueError("truncated request body")
            payload = json.loads(data.decode("utf-8"), parse_constant=_reject_constant)
        except (ValueError, RecursionError):
            self._error(HTTPStatus.BAD_REQUEST, "invalid_json", "Expected a complete UTF-8 JSON document")
            return
        if not isinstance(payload, dict):
            self._error(HTTPStatus.BAD_REQUEST, "invalid_request", "Expected a JSON object")
            return
        png = None
        try:
            if path == "/v1/score/candidates":
                response = score_candidates(
                    payload, self.server.embeddings, upper_body_parser=self.server.upper_body_parser,
                )
            elif path == "/v1/preferences/summarize":
                response = summarize_preferences(payload)
            elif path == "/v1/face/compare":
                response = compare_faces(payload, self.server.embeddings)
            elif path == "/v1/guide/compose":
                response = compose_visual_guide(payload)
            else:
                png = render_contact_sheet(
                    payload, self.server.embeddings, upper_body_parser=self.server.upper_body_parser,
                )
        except InputError as error:
            self._error(HTTPStatus.BAD_REQUEST, "invalid_request", str(error))
            return
        except Exception as error:
            logger.error("Evaluator failed (%s)", type(error).__name__)
            self._error(HTTPStatus.INTERNAL_SERVER_ERROR, "internal_error", "Evaluation failed")
            return
        if png is not None:
            self._send(HTTPStatus.OK, png, "image/png")
        else:
            self._json(HTTPStatus.OK, response)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-face-warmup", action="store_true", help="Skip startup inference for InsightFace")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    with EvaluatorServer((args.host, args.port), warmup_face=not args.no_face_warmup) as server:
        host, port = server.server_address[:2]
        print(f"fit-evaluator listening on http://{host}:{port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
