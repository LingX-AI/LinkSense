import importlib.util
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location("patcher", Path(__file__).resolve().parents[1] / "patch-elasticsearch-jars.py")
patcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patcher)


def write_archive(path: Path, entries: dict[str, str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        for name, value in entries.items():
            archive.writestr(name, value)


def patch_tree_fixture(directory: Path) -> tuple[Path, Path, Path, Path]:
    root = directory / "upstream"
    patches = directory / "patches"
    overlay = directory / "overlay"
    host = Path("modules/test-module/host archive.jar")
    host_entries = {"org/elasticsearch/Host.class": "host-bytecode"}
    listing = []
    for artifact, (old, new, group, classes) in patcher.PATCHES.items():
        metadata = f"META-INF/maven/{group}/{artifact}/pom.properties"
        original = f"{artifact}-{old}.jar"
        replacement = f"{artifact}-{new}.jar"
        write_archive(root / host.parent / original, {metadata: f"version={old}\n"})
        write_archive(patches / replacement, {metadata: f"version={new}\n", f"{classes}New.class": artifact})
        listing.append(original)
        host_entries[f"IMPL-JARS/test/{original}/{metadata}"] = f"version={old}\n"
    host_entries["IMPL-JARS/test/LISTING.TXT"] = "\n".join(listing)
    write_archive(root / host, host_entries)
    write_archive(root / host.parent / "untouched.jar", {"unchanged": "upstream"})
    return root, patches, overlay, host


class PatchTests(unittest.TestCase):
    def test_patch_tree_emits_only_complete_patched_jars_at_their_runtime_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root, patches, overlay, host = patch_tree_fixture(Path(directory))
            patcher.patch_tree(root, patches, overlay)

            self.assertEqual({path.relative_to(overlay) for path in overlay.rglob("*") if path.is_file()}, {
                host,
                host.parent / "jackson-core-2.21.7.jar",
                host.parent / "jackson-databind-2.21.7.jar",
                host.parent / "jsoup-1.23.2.jar",
            })
            with zipfile.ZipFile(overlay / host) as archive:
                self.assertEqual(archive.read("org/elasticsearch/Host.class"), b"host-bytecode")
                self.assertEqual(
                    archive.read("IMPL-JARS/test/LISTING.TXT").decode().splitlines(),
                    ["jackson-core-2.21.7.jar", "jackson-databind-2.21.7.jar", "jsoup-1.23.2.jar"],
                )
                self.assertIn("IMPL-JARS/test/jackson-core-2.21.7.jar/com/fasterxml/jackson/core/New.class", archive.namelist())
                self.assertIn("IMPL-JARS/test/jackson-databind-2.21.7.jar/com/fasterxml/jackson/databind/New.class", archive.namelist())
                self.assertIn("IMPL-JARS/test/jsoup-1.23.2.jar/org/jsoup/New.class", archive.namelist())

    def test_patch_tree_fails_when_a_patched_host_archive_cannot_be_staged(self):
        with tempfile.TemporaryDirectory() as directory:
            root, patches, overlay, host = patch_tree_fixture(Path(directory))
            copy = shutil.copy2

            def fail_host_copy(source: Path, destination: Path) -> str:
                if destination == overlay / host:
                    raise OSError("cannot stage host archive")
                return copy(source, destination)

            with patch.object(patcher.shutil, "copy2", side_effect=fail_host_copy):
                with self.assertRaisesRegex(OSError, "cannot stage host archive"):
                    patcher.patch_tree(root, patches, overlay)

    def test_replaces_embedded_bytecode_and_provider_listing_without_losing_host_code(self):
        with tempfile.TemporaryDirectory() as directory:
            host = Path(directory) / "host.jar"
            patch = Path(directory) / "patch.jar"
            metadata = patcher.metadata_path("com.fasterxml.jackson.core", "jackson-core")
            prefix = "IMPL-JARS/x-content/jackson-core-2.21.6.jar/"
            with zipfile.ZipFile(host, "w") as archive:
                archive.writestr(prefix + metadata, "version=2.21.6\n")
                archive.writestr(prefix + "com/fasterxml/jackson/core/Old.class", b"old-bytecode")
                archive.writestr("IMPL-JARS/x-content/LISTING.TXT", "jackson-core-2.21.6.jar\nother.jar\n")
                archive.writestr("org/elasticsearch/Host.class", b"host-bytecode")
            with zipfile.ZipFile(patch, "w") as archive:
                archive.writestr(metadata, "version=2.21.7\n")
                archive.writestr("com/fasterxml/jackson/core/New.class", b"patched-bytecode")
            self.assertTrue(patcher.patch_archive(host, "jackson-core", patch))
            with zipfile.ZipFile(host) as archive:
                self.assertFalse(any(name.startswith(prefix) for name in archive.namelist()))
                self.assertEqual(archive.read("IMPL-JARS/x-content/jackson-core-2.21.7.jar/com/fasterxml/jackson/core/New.class"), b"patched-bytecode")
                self.assertEqual(archive.read("org/elasticsearch/Host.class"), b"host-bytecode")
                self.assertEqual(archive.read("IMPL-JARS/x-content/LISTING.TXT"), b"jackson-core-2.21.7.jar\nother.jar\n")

    def test_direct_embedding_preserves_main_manifest_and_rejects_wrong_patch(self):
        with tempfile.TemporaryDirectory() as directory:
            host = Path(directory) / "host.jar"
            patch = Path(directory) / "patch.jar"
            metadata = patcher.metadata_path("com.fasterxml.jackson.core", "jackson-core")
            with zipfile.ZipFile(host, "w") as archive:
                archive.writestr(metadata, "version=2.21.6\n")
                archive.writestr("com/fasterxml/jackson/core/Old.class", b"old")
                archive.writestr("META-INF/MANIFEST.MF", "Main-Class: Host\n")
            with zipfile.ZipFile(patch, "w") as archive:
                archive.writestr(metadata, "version=2.21.7\n")
                archive.writestr("com/fasterxml/jackson/core/New.class", b"new")
                archive.writestr("META-INF/MANIFEST.MF", "Main-Class: Library\n")
            patcher.patch_archive(host, "jackson-core", patch)
            with zipfile.ZipFile(host) as archive:
                self.assertEqual(archive.read("META-INF/MANIFEST.MF"), b"Main-Class: Host\n")
                self.assertNotIn("com/fasterxml/jackson/core/Old.class", archive.namelist())
            with zipfile.ZipFile(patch, "w") as archive:
                archive.writestr(metadata, "version=2.21.6\n")
            with self.assertRaises(ValueError):
                patcher.patch_archive(host, "jackson-core", patch)

    def test_signed_archive_cannot_be_silently_rewritten(self):
        with tempfile.TemporaryDirectory() as directory:
            host = Path(directory) / "host.jar"
            patch = Path(directory) / "patch.jar"
            metadata = patcher.metadata_path("com.fasterxml.jackson.core", "jackson-core")
            with zipfile.ZipFile(host, "w") as archive:
                archive.writestr(metadata, "version=2.21.6\n")
                archive.writestr("META-INF/vendor.SF", "signature")
            with zipfile.ZipFile(patch, "w") as archive:
                archive.writestr(metadata, "version=2.21.7\n")
            with self.assertRaises(ValueError):
                patcher.patch_archive(host, "jackson-core", patch)


if __name__ == "__main__":
    unittest.main()
