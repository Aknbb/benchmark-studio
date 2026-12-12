"""Byte-range downloads for portable benchmark packages."""

from contextlib import closing
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from http.client import HTTPConnection
import json
from time import monotonic, sleep
import unittest

from . import test_bundles as fixtures


class PeriodDownloadRangeTest(unittest.TestCase):
    def setUp(self):
        self.panel = fixtures.ClientBundleTest()
        self.addCleanup(self.panel.doCleanups)
        self.panel.setUp()

    def assert_partial(self, response, original, start, end):
        status, headers, content = response
        self.assertEqual(status, 206, response)
        self.assertEqual(content, original[start:end + 1])
        self.assertEqual(headers["Content-Range"], f"bytes {start}-{end}/{len(original)}")
        self.assertEqual(headers["Content-Length"], str(end - start + 1))
        self.assertEqual(headers["ETag"], f'"{sha256(original).hexdigest()}"')
        self.assertEqual(headers["Accept-Ranges"], "bytes")
        self.assertIn("attachment", headers["Content-Disposition"])

    def test_bundle_ranges_and_head(self):
        original = self.panel.fallback.read_bytes()
        size = len(original)
        etag = f'"{sha256(original).hexdigest()}"'
        with self.panel.service():
            request = self.panel.request
            status, headers, body = request("HEAD", "/download", headers={"Range": "bytes=0-2"})
            self.assertEqual((status, headers["Content-Length"], body), (200, str(size), b""))
            self.assertEqual((headers["ETag"], headers["Accept-Ranges"]), (etag, "bytes"))
            self.assertNotIn("Content-Range", headers)

            for value, start, end in (("bytes=2-8", 2, 8), ("bytes=7-", 7, size - 1),
                                      ("bytes=-7", size - 7, size - 1), ("Bytes=50-999999", 50, size - 1),
                                      ("bytes=-" + "9" * 5000, 0, size - 1)):
                with self.subTest(value=value[:20]):
                    self.assert_partial(request("GET", "/download", headers={"Range": value}), original, start, end)

            for value in (f"bytes={size}-", "bytes=-0"):
                status, headers, body = request("GET", "/download", headers={"Range": value})
                self.assertEqual((status, headers["Content-Range"], body), (416, f"bytes */{size}", b""))
                self.assertEqual((headers["Content-Length"], headers["ETag"]), ("0", etag))
                self.assertNotIn("Content-Disposition", headers)

            ignored = [
                {"Range": "bytes=9-3"}, {"Range": "bytes=0-2,5-6"}, {"Range": "lines=0-1"},
                {"Range": "bytes=0-2", "If-Range": f"W/{etag}"},
                {"Range": "bytes=0-2", "If-Range": "Fri, 13 Nov 2026 00:00:00 GMT"},
            ]
            for selection in ignored:
                with self.subTest(selection=selection):
                    status, headers, body = request("GET", "/download", headers=selection)
                    self.assertEqual((status, body), (200, original))
                    self.assertNotIn("Content-Range", headers)

            status, headers, body = request("GET", "/", headers={"Range": "bytes=0-2"})
            self.assertEqual(status, 200)
            self.assertTrue(len(body) > 3)
            self.assertNotIn("Accept-Ranges", headers)

    def publish(self, admin, revision, version, day):
        releases = "/api/admin/client-releases"
        request = self.panel.request

        def post(route, body):
            return request("POST", route, json.dumps(body), {**admin, "Content-Type": "application/json"})

        components = []
        for content in (fixtures.component_zip("base", "studio", version=version, benchmark_period=True),
                        fixtures.component_zip("target", "alpha", version=version)):
            status, _, payload = request("POST", releases + "/components", content,
                                         {**admin, "Content-Type": "application/zip"})
            self.assertEqual(status, 201, payload)
            components.append(payload["component"]["sha256"])
        recipe = {"id": "alpha", "name": "Alpha", "targetIds": ["alpha"], "scenarioIds": ["portable-test"]}
        status, _, payload = post(releases + "/draft", {"revision": revision - 1, "components": components,
                                                        "recipes": [recipe]})
        self.assertEqual(status, 200, payload)
        status, _, payload = post(releases + "/build", {"revision": revision})
        self.assertEqual(status, 202, payload)
        deadline = monotonic() + 15
        while monotonic() < deadline:
            job = request("GET", releases, headers=admin)[2]["job"]
            if job["state"] != "building":
                break
            sleep(0.02)
        self.assertEqual(job["state"], "ready", job)
        status, _, payload = post(releases + "/publish", {"revision": revision, "jobId": job["id"]})
        self.assertEqual(status, 200, payload)
        status, _, period = post("/api/sprints", {"name": f"Period {revision}", "startDate": str(day),
                                                 "endDate": str(day), "releaseId": job["id"], "graceDays": 0})
        self.assertEqual(status, 201, period)
        return f"/download/period/{period['id']}/alpha"

    def test_period_resumes_original_bytes_after_release_rotation(self):
        today = datetime.now(UTC).date()
        request = self.panel.request
        with self.panel.service():
            admin = self.panel.login()
            original_url = self.publish(admin, 1, "0.8.0", today - timedelta(days=1))
            _, full_headers, previous_full = request("GET", "/download")
            named = next(entry for entry in request("GET", "/api/client-bundles")[2]["bundles"]
                         if entry["id"] == "alpha")
            previous_named_url = "/" + named["url"]
            status, _, previous_named = request("GET", previous_named_url)
            self.assertEqual(status, 200)
            self.assert_partial(request("GET", previous_named_url, headers={"Range": "bytes=0-8"}), previous_named, 0, 8)

            status, original_headers, original = request("GET", original_url)
            self.assertEqual(status, 200)
            original_tag = original_headers["ETag"]
            with closing(HTTPConnection("127.0.0.1", self.panel.port, timeout=15)) as connection:
                connection.request("GET", self.panel.prefix + original_url, headers={"Host": self.panel.authority})
                with connection.getresponse() as interrupted:
                    self.assertEqual(interrupted.status, 200)
                    received = interrupted.read(97)

            new_url = self.publish(admin, 2, "0.9.0", today)
            remainder = request("GET", original_url, headers={"Range": "bytes=97-", "If-Range": original_tag})
            self.assert_partial(remainder, original, 97, len(original) - 1)
            self.assertEqual(sha256(received + remainder[2]).hexdigest(), original_tag.strip('"'))

            status, new_headers, current = request("GET", new_url, headers={"Range": "bytes=97-", "If-Range": original_tag})
            self.assertEqual(status, 200)
            self.assertNotEqual(current, original)
            self.assertEqual(new_headers["ETag"], f'"{sha256(current).hexdigest()}"')
            self.assertEqual(request("GET", previous_named_url, headers={"Range": "bytes=97-"})[0], 404)
            status, headers, current_full = request("GET", "/download",
                                                    headers={"Range": "bytes=97-", "If-Range": full_headers["ETag"]})
            self.assertEqual(status, 200)
            self.assertNotEqual(current_full, previous_full)
            self.assertNotEqual(headers["ETag"], full_headers["ETag"])
