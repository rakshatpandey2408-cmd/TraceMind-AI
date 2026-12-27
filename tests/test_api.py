"""Exercise actual ASGI requests with an in-process HTTP client."""
import json
import unittest
import httpx

from scripts.build_demo import build_demo
from tracemind.api import MAX_REQUEST_BYTES, app
from tracemind.demo import generate_demo


class APITests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                       base_url="http://test", trust_env=False)
        baseline, observed = generate_demo()
        self.payload = {"baseline_csv": baseline, "observed_csv": observed}

    async def asyncTearDown(self):
        await self.client.aclose()

    async def test_dashboard_and_health(self):
        self.assertEqual((await self.client.get("/api/health")).json(), {"status": "ok"})
        for path in ("/", "/static/app.js", "/static/style.css", "/static/charts.js", "/openapi.json"):
            self.assertEqual((await self.client.get(path)).status_code, 200)

    async def test_sample_downloads(self):
        for dataset in ("baseline", "observed"):
            response = await self.client.get("/api/demo-data", params={"dataset": dataset})
            self.assertEqual(response.text, self.payload[dataset + "_csv"])

    async def test_real_csv_upload_matches_demo(self):
        response = await self.client.post("/api/analyze", json=self.payload)
        self.assertEqual(response.status_code, 200, response.text[:300])
        demo = (await self.client.get("/api/demo")).json()
        self.assertEqual(demo.pop("benchmark")["windows"], 320)
        self.assertEqual(response.json(), demo)

    async def test_valid_chunked_body(self):
        body = json.dumps(self.payload).encode()

        async def chunks():
            yield body[:50]
            yield body[50:]

        response = await self.client.post("/api/analyze", content=chunks(),
                                          headers={"Content-Type": "application/json"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["points"]), 320)

    async def test_bad_input_becomes_422(self):
        for body in ({}, {"baseline_csv": "secret"}, {**self.payload, "observed_csv": "a,b\n"}):
            response = await self.client.post("/api/analyze", json=body)
            self.assertEqual(response.status_code, 422)
            self.assertNotIn("secret", response.text)

    async def test_oversized_request(self):
        r = await self.client.post("/api/analyze", content=b"x" * (MAX_REQUEST_BYTES + 1))
        self.assertEqual(r.status_code, 413)

    async def test_chunked_body_limit(self):
        async def chunks():
            yield b"x" * MAX_REQUEST_BYTES
            yield b"x"

        self.assertEqual((await self.client.post("/api/analyze", content=chunks())).status_code, 413)

    async def test_standalone_demo_embeds_results_and_assets(self):
        snapshot = build_demo()
        self.assertIn('"windows":320', snapshot)
        self.assertNotIn('src="/static/', snapshot)
        self.assertNotIn('href="/static/', snapshot)


if __name__ == "__main__":
    unittest.main()
