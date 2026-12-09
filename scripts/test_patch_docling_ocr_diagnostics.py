from pathlib import Path
from runpy import run_path
from types import SimpleNamespace
import unittest


PATCH = (
    Path(__file__).resolve().parents[1]
    / "deploy/hardened/patch-docling-ocr-diagnostics.py"
)
add_empty_result_diagnostics = run_path(str(PATCH))["add_empty_result_diagnostics"]


SOURCE = '''import logging

_log = logging.getLogger(__name__)


def convert(page, ocr_rects, high_res_image, reader):
    self = SimpleNamespace(scale=2.0)
    if True:
        if True:
            for _ in [None]:
                if True:
                    for ocr_rect in ocr_rects:
                        result = reader()
                        if result is None:
                            _log.warning("RapidOCR returned empty result!")
                            continue
'''


class DoclingOcrDiagnosticsPatchTest(unittest.TestCase):
    def test_reports_page_image_and_runtime_details_without_document_content(self):
        patched = add_empty_result_diagnostics(SOURCE)
        self.assertIn("from importlib.metadata import version as package_version", patched)
        namespace = {"SimpleNamespace": SimpleNamespace}
        exec(compile(patched, "docling_rapidocr_fixture", "exec"), namespace)
        namespace["package_version"] = lambda name: "3.10.1"

        class Rect:
            def as_tuple(self):
                return (10, 20, 500, 800)

        page = SimpleNamespace(page_no=3, _backend=object())
        image = SimpleNamespace(width=6000, height=4000, mode="I;16")
        with self.assertLogs(namespace["_log"], level="WARNING") as captured:
            namespace["convert"](page, [Rect()], image, lambda: None)

        message = captured.records[0].getMessage()
        self.assertIn("page_index=3", message)
        self.assertIn("rect=(10, 20, 500, 800)", message)
        self.assertIn("image=6000x4000", message)
        self.assertIn("mode=I;16", message)
        self.assertIn("backend=object", message)
        self.assertIn("scale=2.0", message)
        self.assertIn("rapidocr=3.10.1", message)

    def test_rejects_unrecognized_adapter(self):
        with self.assertRaisesRegex(ValueError, "no longer matches"):
            add_empty_result_diagnostics("import logging\n")


if __name__ == "__main__":
    unittest.main()
