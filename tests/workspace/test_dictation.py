"""No sound device, provider or robot required."""
import base64
import importlib.util
import io
from pathlib import Path
import unittest
import wave

path = Path(__file__).resolve().parents[2] / "src-tauri/src/workspace/remote_start/dictate.py"
spec = importlib.util.spec_from_file_location("dictation", path)
listener = importlib.util.module_from_spec(spec)
spec.loader.exec_module(listener)


class Dictation(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.gap = 0
        self.stopped = 0

    def send(self, event, attempts=1):
        op = event["command"]["operation"]
        self.calls.append(op)
        if op == "start_listening":
            return {"listening": {"stream_id": "mine"}}
        self.assertEqual(event["command"]["stream_id"], "mine")
        if op == "stop_listening":
            self.stopped += 1
            return {}
        seq = event["command"]["after_sequence"] + 1
        return {"chunk": {"stream_id": "mine", "data": base64.b64encode(bytes(3200)),
                          "sequence": seq, "sample_start": seq * 1600,
                          "frames": 1600, "sample_format": "s16le", "gap_chunks": self.gap}}

    def capture(self, actions, clock=lambda: 0):
        acts = iter(actions)
        return listener.capture({"command": {"operation": "start_listening"}}, self.send,
                                lambda: next(acts, None), lambda db: None, clock)

    def test_conversation_waits_for_speech_then_ends_on_silence(self):
        levels = []
        def send(event, attempts=1):
            reply = self.send(event, attempts)
            if "chunk" in reply and 24 <= reply["chunk"]["sequence"] < 32:
                reply["chunk"]["data"] = base64.b64encode(bytes([0, 12]) * 1600)
            return reply
        result = listener.capture({"command":{"operation":"start_listening"}, "conversation":True},
                                  send, lambda:"heartbeat", levels.append, lambda:0)
        self.assertEqual(len(levels), 41)
        self.assertGreater(levels[25], levels[0])
        self.assertTrue(result.startswith(b"RIFF"))
        self.assertEqual(self.stopped, 1)

    def test_finish_and_limit(self):
        for actions, frames in [(["heartbeat"] * 12 + ["finish"], 17600),
                                (["heartbeat"], 320000)]:
            with wave.open(io.BytesIO(self.capture(actions))) as wav:
                self.assertEqual(wav.getnframes(), frames)
                self.assertEqual(wav.getframerate(), 16000)
        self.assertEqual(self.stopped, 2)

    def test_cancel_gap_and_lease_expiry(self):
        self.assertFalse(self.capture(["cancel"]))
        self.assertFalse(self.calls)
        self.assertFalse(self.capture(["heartbeat", "cancel"]))
        self.assertFalse(self.capture(["heartbeat"], iter([0, 0, 3]).__next__))
        self.gap = 1
        with self.assertRaises(ValueError):
            self.capture(["heartbeat"])
        self.assertEqual(self.stopped, 3)


if __name__ == "__main__":
    unittest.main()
