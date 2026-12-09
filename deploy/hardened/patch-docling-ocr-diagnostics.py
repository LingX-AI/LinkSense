from pathlib import Path
import sys


_LOGGING_IMPORT = "import logging\n"
_VERSION_IMPORT = "import logging\nfrom importlib.metadata import version as package_version\n"
_EMPTY_RESULT = '                        if result is None:\n                            _log.warning("RapidOCR returned empty result!")\n                            continue\n'
_DIAGNOSTIC_RESULT = '''                        if result is None:
                            _log.warning(
                                "RapidOCR returned empty result "
                                "(page_index=%s, rect=%s, image=%sx%s, mode=%s, "
                                "backend=%s, scale=%s, rapidocr=%s)",
                                page.page_no,
                                ocr_rect.as_tuple(),
                                high_res_image.width,
                                high_res_image.height,
                                high_res_image.mode,
                                type(page._backend).__name__,
                                self.scale,
                                package_version("rapidocr"),
                            )
                            continue
'''


def add_empty_result_diagnostics(source: str) -> str:
    if source.count(_LOGGING_IMPORT) != 1 or source.count(_EMPTY_RESULT) != 1:
        raise ValueError("Docling's RapidOCR adapter no longer matches the diagnostics patch")
    return source.replace(_LOGGING_IMPORT, _VERSION_IMPORT).replace(
        _EMPTY_RESULT, _DIAGNOSTIC_RESULT
    )


if __name__ == "__main__":
    path = Path(sys.argv[1])
    path.write_text(
        add_empty_result_diagnostics(path.read_text(encoding="utf-8")), encoding="utf-8"
    )
