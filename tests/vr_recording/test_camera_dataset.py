"""Offline round trip using the installed LeRobot package and no hardware."""
import base64
import io
import json
import tempfile
import unittest
from pathlib import Path

import pyarrow.parquet as pq
from PIL import Image

from scripts.robot_bridge.camera_dataset import save


class CameraEpisode(unittest.TestCase):
    def test_round_trip(self):
        buffer = io.BytesIO()
        Image.new("RGB", (480, 360), "blue").save(buffer, format="JPEG")
        jpeg = base64.b64encode(buffer.getvalue()).decode()
        commands = [
            {},
            {"operation": "servo", "joint": "left_elbow_flex.pos", "target": 2.0},
            {"operation": "drive", "direction": "forward"},
            {},
        ]
        frames = [
            {"state": {"left_elbow_flex.pos": 1.0, "x.vel": 0.0},
             "sent": sent, "speed": 0.1, "jpeg": jpeg, "elapsed": i * 0.25}
            for i, sent in enumerate(commands)
        ]
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
            staging = Path(folder) / "vulcan-recording" / ".test.partial"
            root = Path(folder) / "vulcan-studio" / "test"
            save(frames, staging, "test")
            root.parent.mkdir()
            staging.rename(root)
            info = json.loads((root / "meta/info.json").read_text())
            self.assertEqual(info["codebase_version"], "v3.0")
            self.assertEqual(info["total_frames"], 4)
            self.assertEqual(info["total_episodes"], 1)
            rows = pq.read_table(next((root / "data").rglob("*.parquet"))).to_pylist()
            self.assertEqual(rows[1]["action"], [2.0, 0.0])
            self.assertAlmostEqual(rows[2]["action"][1], 0.1)
            self.assertEqual(rows[3]["action"], [1.0, 0.0])
            self.assertTrue(rows[0]["observation.images.operator"]["bytes"])


if __name__ == "__main__":
    unittest.main()
