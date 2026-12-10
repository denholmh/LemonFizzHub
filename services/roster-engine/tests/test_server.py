import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from engine.server import Handler


class Server(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def post(self, path, body):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        req = Request(self.base + path, data=data, headers={"content-type": "application/json"})
        try:
            with urlopen(req) as res:
                return res.status, json.loads(res.read())
        except HTTPError as err:
            return err.code, json.loads(err.read())

    def test_health(self):
        with urlopen(self.base + "/healthz") as res:
            self.assertEqual(json.loads(res.read())["ok"], True)

    def test_solves(self):
        status, body = self.post(
            "/solve",
            {
                "days": [{"date": "2027-01-04", "opens": 600, "closes": 840, "staff": 1}],
                "people": [{"id": "ann", "business": "a", "days": {"2027-01-04": {"windows": [[0, 1440]]}}}],
                "businesses": [{"id": "a", "targetMinutes": 240, "requiredMinutes": 240}],
                "timeLimitSeconds": 5,
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["assignments"], [{"person": "ann", "date": "2027-01-04", "start": 600, "end": 840}])

    def test_rejects_bad_input(self):
        self.assertEqual(self.post("/solve", b"not json")[0], 400)
        self.assertEqual(self.post("/solve", {"days": [], "minShiftMinutes": 300, "maxShiftMinutes": 200})[0], 400)
        self.assertEqual(self.post("/elsewhere", {})[0], 404)
