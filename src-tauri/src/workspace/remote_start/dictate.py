"""One foreground Desktop dictation. No files, user-supplied commands or network listener."""
import base64
import array
import math
import io
import json
import os
import select
import signal
import sys
import time
import uuid
import wave


def exchange(sock, event, attempts=1):
    # Retry starts/stops using the SAME idempotency key, never a fresh Start.
    for _ in range(attempts):
        sock.send_json(event)
        end = time.monotonic() + 0.65
        while time.monotonic() < end:
            if not sock.poll(80):
                continue
            result = sock.recv_json()
            if (result.get("request_id") == event["request_id"]
                    and result.get("session_id") == event["session_id"]):
                if result["status"] != "completed":
                    raise RuntimeError("rejected")
                return result
    raise TimeoutError()


def control():
    if not select.select([0], [], [], 0)[0]:
        return None
    data = os.read(0, 64)
    if not data or b"x" in data:
        return "cancel"
    return "finish" if b"f" in data else "heartbeat"


def capture(request, send, read, report, clock=time.monotonic):
    conversation = request.pop("conversation", False)
    def event(**command):
        return dict(request, request_id=uuid.uuid4().hex, command=command)

    if read() != "heartbeat":
        return b""
    start = clock()
    last = start
    stream = send(request, 3)["listening"]["stream_id"]
    cursor = 0
    pcm = bytearray()
    talking = False
    loud = quiet = 0
    limit = 300 if conversation else 22
    try:
        while len(pcm) < 32000 * 20 and clock() - start < limit:
            action = read()
            if action == "cancel" or clock() - last > 2:
                return b""
            if action == "finish":
                break
            if action == "heartbeat":
                last = clock()
            seq = cursor
            chunk = send(event(operation="get_listening_chunk",
                               stream_id=stream, after_sequence=seq - 1))["chunk"]
            if chunk.get("error") or chunk.get("eof") or chunk["stream_id"] != stream:
                raise ValueError()
            if chunk.get("pending"):
                time.sleep(0.035)
                continue
            data = base64.b64decode(chunk["data"], validate=True)
            if (chunk["sequence"] != seq or chunk["sample_start"] != seq * 1600
                    or chunk["gap_chunks"] or chunk["frames"] != 1600
                    or chunk["sample_format"] != "s16le" or len(data) != 3200):
                raise ValueError()
            cursor += 1
            samples = array.array("h", data)
            rms = math.sqrt(sum(s*s for s in samples) / len(samples))
            db = round(20 * math.log10(max(1, rms) / 32768))
            report(db)
            pcm.extend(data)
            if conversation:
                loud = loud + 1 if db >= -42 else 0
                talking = talking or loud >= 3
                quiet = quiet + 1 if db < -45 else 0
                if talking and quiet >= 9:
                    break
                if not talking and len(pcm) > 32000:
                    del pcm[:3200]
    finally:
        send(event(operation="stop_listening", stream_id=stream), 3)

    if conversation and (not talking or quiet < 9):
        return b""
    if len(pcm) < 9600:
        return b""
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(pcm)
    return out.getvalue()


def main():
    import zmq
    # Keep the local Stop path alive on an SSH hangup.
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGPIPE, signal.SIG_IGN)
    request = json.loads(sys.stdin.buffer.readline(8192))
    with open("/run/sourccey-host/sample", encoding="utf8") as sample:
        identity = json.load(sample)["events"]
    if (request["command"] != {"operation": "start_listening", "device_id": "microphone"}
            or not identity["enabled"] or any(request[k] != identity[k]
                for k in ("session_id", "robot_id", "profile_id"))):
        return
    with zmq.Context() as ctx, ctx.socket(zmq.DEALER) as sock:
        sock.linger = 0
        sock.immediate = True
        sock.sndtimeo = 700
        sock.maxmsgsize = 16384
        sock.connect("tcp://127.0.0.1:5557")
        print("ready", flush=True)
        if not select.select([0], [], [], 2)[0]:
            return
        wav = capture(request, lambda *args: exchange(sock, *args), control,
                      lambda db: print(f"level {db}", flush=True))
        print(len(wav), flush=True)
        sys.stdout.buffer.write(wav)


if __name__ == "__main__":
    main()
