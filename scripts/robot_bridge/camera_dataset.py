"""Convert one bounded desktop session into a local LeRobot v3 episode."""
import base64
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from lerobot.datasets.lerobot_dataset import LeRobotDataset


def sample(frame, names):
    state = [frame["state"][name] for name in names]
    action = dict(zip(names, state))
    for key in ("x.vel", "y.vel", "theta.vel"):
        if key in action:
            action[key] = 0.0
    sent = frame["sent"]
    if sent.get("operation") == "servo":
        action[sent["joint"]] = sent["target"]
    elif sent.get("operation") == "drive":
        key, sign = {"forward": ("x.vel", 1), "backward": ("x.vel", -1),
                     "turn_left": ("theta.vel", 1), "turn_right": ("theta.vel", -1)}[sent["direction"]]
        action[key] = sign * frame["speed"]
    if action.keys() != set(names):
        raise ValueError("Missing robot feedback for recorded action")
    with Image.open(io.BytesIO(base64.b64decode(frame["jpeg"], validate=True))) as image:
        if image.size != (480, 360):
            raise ValueError("Unexpected camera dimensions")
        rgb = np.asarray(image.convert("RGB"))
    return {
        "task": "Mirror the camera operator",
        "observation.images.operator": rgb,
        "observation.state": np.asarray(state, dtype=np.float32),
        "action": np.asarray([action[name] for name in names], dtype=np.float32),
        "elapsed_seconds": np.asarray([frame["elapsed"]], dtype=np.float32),
    }


def save(frames, root, name=None):
    names = sorted(frames[0]["state"])
    if not names or any(set(f["state"]) != set(names) for f in frames):
        raise ValueError("Robot feedback changed during recording")
    vector = {"dtype": "float32", "shape": (len(names),), "names": names}
    dataset = LeRobotDataset.create(
        repo_id=f"vulcan-studio/{name or root.name}", root=root, fps=4, robot_type="sourccey",
        use_videos=False,
        features={"observation.state": vector.copy(), "action": vector.copy(),
                  "elapsed_seconds": {"dtype": "float32", "shape": (1,), "names": ["seconds"]},
                  "observation.images.operator": {"dtype": "image", "shape": (360, 480, 3),
                                                  "names": ["height", "width", "channels"]}},
    )
    try:
        for frame in frames:
            dataset.add_frame(sample(frame, names))
        dataset.save_episode()
    finally:
        dataset.finalize()


if __name__ == "__main__":
    root = Path(sys.argv[1])
    save(json.load(sys.stdin), root, root.name.removeprefix(".").removesuffix(".partial"))
