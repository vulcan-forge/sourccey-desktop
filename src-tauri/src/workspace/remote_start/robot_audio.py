"""Fixed SSH endpoint for Studio. Only JSON data arrives on stdin."""
import json
import sys
import time


def exchange(zmq, event):
    # One bounded event on the host's private socket. Never resubmit a
    # timed-out phrase or fall back to a normal microphone recording.
    with zmq.Context() as context, context.socket(zmq.DEALER) as sock:
        sock.linger = 0
        sock.immediate = 1
        sock.maxmsgsize = 16384
        sock.connect("tcp://127.0.0.1:5557")
        if not sock.poll(1500, zmq.POLLOUT):
            return {"status": "unavailable"}
        sock.send_json(event, flags=zmq.NOBLOCK)
        end = time.monotonic() + event["command"].get("max_duration_ms", 1000) / 1000 + 3
        while time.monotonic() < end:
            if not sock.poll(150, zmq.POLLIN):
                continue
            result = sock.recv_json()
            if (result.get("request_id") != event["request_id"]
                    or result.get("session_id") != event["session_id"]):
                continue
            status = result.get("status")
            if status in ("queued", "playing", "recording"):
                continue
            return {"status": status, "level_dbfs": result.get("level_dbfs")}
        return {"status": "unknown"}


def main():
    event = json.loads(sys.stdin.buffer.readline(8192))
    with open("/run/sourccey-host/sample", encoding="utf8") as sample:
        identity = json.load(sample)["events"]
    if not identity["enabled"] or any(
        event[k] != identity[k] for k in ("session_id", "robot_id", "profile_id")
    ):
        return {"status": "changed"}
    import zmq
    return exchange(zmq, event)


if __name__ == "__main__":
    print(json.dumps(main()))
