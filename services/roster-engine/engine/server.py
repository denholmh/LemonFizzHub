"""HTTP front for the roster engine.

POST /solve   a problem as JSON (see model.py); returns the draft and diagnostics. Asked for
              application/x-ndjson, it streams a line of progress about once a second, then
              a last line with the result (or an error). A `runId` in the problem lets
              POST /stop end it early, keeping the best draft so far.
POST /stop    {"id": runId}: stop that solve.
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
# Streaming solves by run id, so /stop can reach them.
running: dict[str, threading.Event] = {}
running_lock = threading.Lock()
NDJSON = "application/x-ndjson"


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

    def _read_json(self) -> dict | None:
        """The request body as a JSON object, or None after replying 400."""
        length = int(self.headers.get("content-length") or 0)
        if length <= 0 or length > MAX_BODY:
            self._send(HTTPStatus.BAD_REQUEST, {"error": "bad_request", "message": "Body missing or too large"})
            return None
        try:
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError("Expected a JSON object")
            return body
        except ValueError as err:
            self._send(HTTPStatus.BAD_REQUEST, {"error": "bad_request", "message": str(err)})
            return None

    def do_POST(self) -> None:  # noqa: N802
        if self.path == "/stop":
            body = self._read_json()
            if body is None:
                return
            with running_lock:
                stop = running.get(str(body.get("id") or ""))
            if stop is not None:
                stop.set()
            self._send(HTTPStatus.OK, {"stopped": stop is not None})
            return
        if self.path != "/solve":
            self._send(HTTPStatus.NOT_FOUND, {"error": "not_found"})
            return
        problem = self._read_json()
        if problem is None:
            return
        try:
            problem["timeLimitSeconds"] = min(float(problem.get("timeLimitSeconds", 10)), MAX_SECONDS)
            problem.setdefault("workers", WORKERS)
        except (ValueError, TypeError) as err:
            self._send(HTTPStatus.BAD_REQUEST, {"error": "bad_request", "message": str(err)})
            return
        if NDJSON in (self.headers.get("accept") or ""):
            self._solve_streaming(problem)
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
        self._log_solved(problem, result)
        self._send(HTTPStatus.OK, result)

    def _solve_streaming(self, problem: dict) -> None:
        """Streams progress, then the result. A line that can't be written means the API has
        gone (it gave up, or restarted): the solve stops rather than run on for nobody."""
        run_id = str(problem.get("runId") or "")
        stop = threading.Event()
        if run_id:
            with running_lock:
                running[run_id] = stop
        write = threading.Lock()
        self.close_connection = True
        self.send_response(HTTPStatus.OK)
        self.send_header("content-type", NDJSON)
        self.send_header("cache-control", "no-store")
        self.send_header("connection", "close")
        self.end_headers()

        def line(body: dict) -> None:
            with write:
                self.wfile.write(json.dumps(body).encode() + b"\n")
                self.wfile.flush()

        try:
            # Wait for a free slot, saying so, and give up if stopped meanwhile.
            if not slots.acquire(blocking=False):
                line({"type": "waiting"})
                while not slots.acquire(timeout=1):
                    if stop.is_set():
                        line({"type": "result", **_stopped_before_start()})
                        return
                    line({"type": "waiting"})
            try:
                result = solve(problem, on_progress=lambda p: line({"type": "progress", **p}), stop=stop)
            finally:
                slots.release()
            self._log_solved(problem, result)
            line({"type": "result", **result})
        except (BrokenPipeError, ConnectionResetError):
            log.info("solve %s: the client went away", run_id or "(no id)")
        except (ValueError, KeyError, TypeError) as err:
            self._try_line(line, {"type": "error", "error": "bad_request", "message": str(err)})
        except Exception:  # pragma: no cover - logged and reported
            log.exception("solve failed")
            self._try_line(line, {"type": "error", "error": "internal"})
        finally:
            if run_id:
                with running_lock:
                    if running.get(run_id) is stop:
                        del running[run_id]

    @staticmethod
    def _try_line(line, body: dict) -> None:
        try:
            line(body)
        except OSError:
            pass

    @staticmethod
    def _log_solved(problem: dict, result: dict) -> None:
        log.info(
            "solved %s days, %s people: %s in %ss%s",
            len(problem.get("days", [])),
            len(problem.get("people", [])),
            result["status"],
            result["seconds"],
            " (stopped early)" if result.get("stopped") else "",
        )

    def log_message(self, fmt: str, *args) -> None:
        log.debug(fmt, *args)


def _stopped_before_start() -> dict:
    return {
        "status": "failed",
        "stopped": True,
        "seconds": 0,
        "assignments": [],
        "gaps": [],
        "businesses": [],
        "people": [],
    }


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
