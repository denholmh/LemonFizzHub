"""HTTP front for the roster engine.

POST /solve   a problem as JSON (see model.py); returns the draft and diagnostics.
GET  /healthz liveness.

It runs on the stack's private network only: no published port, no database, no secrets.
Solves run a few at a time so a burst of requests can't starve the server's CPUs.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import ortools

from .model import solve

MAX_BODY = 8 * 1024 * 1024
MAX_SECONDS = 120
CONCURRENT = int(os.environ.get("ENGINE_CONCURRENT_SOLVES", "2"))
# CP-SAT runs a portfolio of different strategies, one per worker, and fairness needs several
# of them: on a 2-core server, 8 workers still find the fairest draft in seconds where 2 don't.
WORKERS = int(os.environ.get("ENGINE_WORKERS", str(max(8, os.cpu_count() or 1))))

log = logging.getLogger("roster-engine")
slots = threading.BoundedSemaphore(CONCURRENT)


class Handler(BaseHTTPRequestHandler):
    server_version = "roster-engine"

    def _send(self, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/healthz":
            self._send(HTTPStatus.OK, {"ok": True, "ortools": ortools.__version__})
        else:
            self._send(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/solve":
            self._send(HTTPStatus.NOT_FOUND, {"error": "not_found"})
            return
        length = int(self.headers.get("content-length") or 0)
        if length <= 0 or length > MAX_BODY:
            self._send(HTTPStatus.BAD_REQUEST, {"error": "bad_request", "message": "Body missing or too large"})
            return
        try:
            problem = json.loads(self.rfile.read(length))
            if not isinstance(problem, dict):
                raise ValueError("Expected a JSON object")
            problem["timeLimitSeconds"] = min(float(problem.get("timeLimitSeconds", 10)), MAX_SECONDS)
            problem.setdefault("workers", WORKERS)
        except (ValueError, TypeError) as err:
            self._send(HTTPStatus.BAD_REQUEST, {"error": "bad_request", "message": str(err)})
            return
        with slots:
            try:
                result = solve(problem)
            except (ValueError, KeyError, TypeError) as err:
                self._send(HTTPStatus.BAD_REQUEST, {"error": "bad_request", "message": str(err)})
                return
            except Exception:  # pragma: no cover - logged and reported
                log.exception("solve failed")
                self._send(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "internal"})
                return
        log.info(
            "solved %s days, %s people: %s in %ss",
            len(problem.get("days", [])),
            len(problem.get("people", [])),
            result["status"],
            result["seconds"],
        )
        self._send(HTTPStatus.OK, result)

    def log_message(self, fmt: str, *args) -> None:
        log.debug(fmt, *args)


def main() -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO").upper(), format="%(levelname)s %(message)s")
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer((host, port), Handler)
    log.info("roster engine listening on %s:%s (OR-Tools %s)", host, port, ortools.__version__)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
