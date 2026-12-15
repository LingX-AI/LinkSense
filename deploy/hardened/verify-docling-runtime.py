"""Load the Full edition's conversion models in the final offline image."""

import os
import shutil
from importlib.util import find_spec
from pathlib import Path

import docling_jobkit.orchestrators.rq.orchestrator
import docling_serve.app
from docling.datamodel.pipeline_options import RapidOcrOptions, TableFormerMode
from docling.pipeline.standard_pdf_pipeline import StandardPdfPipeline

models = Path(os.environ["DOCLING_SERVE_ARTIFACTS_PATH"])
options = StandardPdfPipeline.get_default_options()
options.artifacts_path = models
options.do_ocr = True
options.ocr_options = RapidOcrOptions()
options.do_table_structure = True
options.table_structure_options.mode = TableFormerMode.ACCURATE
StandardPdfPipeline(options)

assert os.getuid() == 1001
assert find_spec("ray") is None and shutil.which("uv") is None
assert {entry.name for entry in models.iterdir()} == {
    "RapidOcr",
    "docling-project--docling-layout-heron",
    "docling-project--docling-models",
}
tables = models / "docling-project--docling-models/model_artifacts/tableformer"
assert {entry.name for entry in tables.iterdir()} == {"accurate"}
