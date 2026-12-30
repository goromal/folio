import unittest

import folio_mcp_server as srv
from tests.fakes import FakeFolioClient

BASE = "https://hub/folio/"


class PassageUrlTest(unittest.TestCase):
    def call(self, tool, args, **canned):
        return srv.handle_tool_call(FakeFolioClient(**canned), tool, args)

    def test_passages_carry_their_url(self):
        anchor = {"book_id": 1, "start_block": 2, "start_off": 0, "end_block": 2, "end_off": 4}
        want = {"id": 5, "url": BASE + "#/passage/5"}
        self.assertEqual(want, self.call("folio_get_passage", {"passage_id": 5},
                                         public_url=BASE, get_passage={"id": 5}))
        self.assertEqual(want, self.call("folio_create_passage", anchor,
                                         public_url=BASE, create_passage={"id": 5}))

    def test_search_hits_link_to_their_block(self):
        out = self.call("folio_search", {"book_id": 1, "query": "q"},
                        public_url=BASE, search=[{"block_id": 9, "snippet": "s"}])
        self.assertEqual(out, [{"block_id": 9, "snippet": "s", "url": BASE + "#/block/9"}])

    def test_export_links_passages(self):
        p = {"id": 5, "start_block": 1, "start_off": 0, "end_block": 1, "end_off": 2,
             "highlights": [{"id": 1}], "tags": []}
        out = self.call("folio_export_prepare", {"book_id": 1}, public_url=BASE,
                        list_books=[], list_book_summaries=[], list_book_notes=[],
                        list_book_passages=[p])
        self.assertIn(f"[passage 5]({BASE}#/passage/5)", out["markdown"])

    def test_no_url_without_a_public_address(self):
        self.assertEqual({"id": 5}, self.call("folio_get_passage", {"passage_id": 5},
                                              get_passage={"id": 5}))

    def test_a_backend_without_config_does_not_fail_the_write(self):
        class Old(FakeFolioClient):
            def public_url(self):
                raise Exception("API Error 404")
        out = srv.handle_tool_call(Old(create_passage={"id": 5}), "folio_create_passage", {
            "book_id": 1, "start_block": 2, "start_off": 0, "end_block": 2, "end_off": 4})
        self.assertEqual(out, {"id": 5})


if __name__ == "__main__":
    unittest.main()
