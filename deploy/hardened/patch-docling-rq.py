from pathlib import Path
import sys


def defer_ray_collector(source: str) -> str:
    collector_import = "from docling_serve.ray_metrics_collector import RayCollector\n"
    collector_guard = "    if ray_redis_manager and enable_prometheus:\n"
    lines = source.splitlines(keepends=True)
    if lines.count(collector_import) != 1 or lines.count(collector_guard) != 1:
        raise ValueError("Docling's Ray metrics instrumentation no longer matches the RQ image patch")
    lines.remove(collector_import)
    position = lines.index(collector_guard) + 1
    lines[position:position] = ["        " + collector_import, "\n"]
    return "".join(lines)


if __name__ == "__main__":
    path = Path(sys.argv[1])
    path.write_text(defer_ray_collector(path.read_text(encoding="utf-8")), encoding="utf-8")
