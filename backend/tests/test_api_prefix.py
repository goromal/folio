import tempfile
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from folio_backend.app import create_app


class ApiPrefixTest(unittest.TestCase):
    def client(self):
        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
            pass
        static = tempfile.mkdtemp()
        with open(f"{static}/index.html", "w") as fh:
            fh.write("<title>folio</title>")
        return TestClient(create_app(tmp.name, static_dir=static))

    def test_api_answers_at_the_root_and_beside_the_spa(self):
        c = self.client()
        self.assertEqual(c.post("/folio/api/shelves", json={"name": "A B"}).status_code, 201)
        self.assertEqual(c.get("/shelves").json(), c.get("/folio/api/shelves").json())
        self.assertIn("folio", c.get("/folio/").text)

    def test_prefixed_writes_still_need_the_lease(self):
        with mock.patch.dict("os.environ", {"FOLIO_IS_HUB": "1", "FOLIO_MACHINE": "m"}):
            c = self.client()
        self.assertEqual(c.post("/folio/api/shelves", json={"name": "A"}).status_code, 423)
        self.assertEqual(c.post("/folio/api/lease/acquire").status_code, 200)
        self.assertEqual(c.post("/folio/api/shelves", json={"name": "A"}).status_code, 201)

    def test_prefixed_writes_are_announced(self):
        c = self.client()
        q = c.app.state.view.subscribe()
        c.post("/folio/api/shelves", json={"name": "A"})
        self.assertEqual(q.get_nowait(), {"type": "changed"})
