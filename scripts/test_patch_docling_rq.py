from pathlib import Path
from runpy import run_path
import unittest


PATCH = Path(__file__).resolve().parents[1] / "deploy/hardened/patch-docling-rq.py"
defer_ray_collector = run_path(str(PATCH))["defer_ray_collector"]


class DoclingRqPatchTest(unittest.TestCase):
    def test_defers_the_ray_import_until_ray_metrics_are_requested(self):
        source = (
            "from docling_serve.ray_metrics_collector import RayCollector\n\n"
            "def setup(ray_redis_manager=None, enable_prometheus=True):\n"
            "    if ray_redis_manager and enable_prometheus:\n"
            "        return RayCollector(ray_redis_manager)\n"
            "    return None\n"
        )
        patched = defer_ray_collector(source)
        self.assertIn(
            "    if ray_redis_manager and enable_prometheus:\n"
            "        from docling_serve.ray_metrics_collector import RayCollector\n",
            patched,
        )
        namespace = {}
        exec(compile(patched, "docling_otel_fixture", "exec"), namespace)
        self.assertIsNone(namespace["setup"]())
        self.assertIsNone(namespace["setup"](object(), enable_prometheus=False))

    def test_rejects_unrecognized_instrumentation(self):
        with self.assertRaisesRegex(ValueError, "no longer matches"):
            defer_ray_collector("def setup():\n    return None\n")


if __name__ == "__main__":
    unittest.main()
