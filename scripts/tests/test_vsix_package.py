from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
import xml.etree.ElementTree as ET
import zipfile


ROOT = Path(__file__).resolve().parents[2]


class VsixPackage(unittest.TestCase):
    def test_all_package_parts_declare_a_content_type(self):
        build = runpy.run_path(str(ROOT / "apps/editor/package.py"))["build"]
        with TemporaryDirectory() as output, zipfile.ZipFile(build(Path(output))) as archive:
            types = ET.fromstring(archive.read("[Content_Types].xml"))
            defaults = {item.attrib["Extension"]: item.attrib["ContentType"]
                        for item in types.findall("{*}Default")}
            for name in archive.namelist():
                if name != "[Content_Types].xml":
                    self.assertTrue(defaults.get(Path(name).suffix[1:]), name)
            self.assertEqual(archive.read("extension/engine/ado-windows.ps1"),
                             (ROOT / "packages/engine/ado-windows.ps1").read_bytes())
