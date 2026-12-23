from collections import defaultdict, deque
import os
import threading
import time
import cv2
import numpy as np
import torch
from ultralytics import YOLO
from nodes.tracker import CountingLine, TrackerState

# Hardcoded configuration
#MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL11sSEG.pt"
MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL11sbox.pt"
# MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL11mSEG.pt"
# MODEL_PATH = r"f:\CODING\vehicledetect\model\BALL1mBOX.pt"
# MODEL_PATH = r"f:\CODING\vehicledetect\model\ballx_segment.pt"

VIDEO_PATH = r"f:\CODING\vehicledetect\video\test_video.mp4"
DET_PATH = r"f:\CODING\vehicledetect\det.txt"
STREAM_FPS = 30.0
DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"
IMGSZ = 640
CONF = 0.25
WARMUP = 10
MOVING_AVG_WINDOW = 30

# Counting line threshold (sesuai flow /6 di annodes.db)
COUNTING_LINE = CountingLine(
    a=(0.0, 0.6394703774539447),
    b=(1.0, 0.6462323422995331),
    reverse=False,
)


class VirtualRtspStream:
    """Simulates a fixed-FPS RTSP camera stream from a local video file (single pass, drops unread frames)."""

    def __init__(self, video_path: str, target_fps: float = 30.0):
        self.video_path = video_path
        self.target_fps = target_fps
        self.interval = 1.0 / target_fps
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._running = False
        self._eof = False
        self._thread = None
        self._latest_frame = None
        self._frame_id = 0
        self._cap = None
        self.width = 0
        self.height = 0
        self.total_frames = 0
        self.first_frame = None

    def open(self) -> None:
        cap = cv2.VideoCapture(self.video_path)
        if not cap.isOpened():
            raise RuntimeError(f"Gagal membuka video: {self.video_path}")
        self.width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        self.height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        self.total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        ok, frame = cap.read()
        if not ok or frame is None:
            cap.release()
            raise RuntimeError(f"Video kosong atau gagal membaca frame pertama: {self.video_path}")
        self.first_frame = frame
        cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
        self._cap = cap

    def start(self) -> None:
        if self._cap is None:
            self.open()
        self._eof = False
        self._running = True
        self._thread = threading.Thread(target=self._produce, args=(self._cap,), daemon=True)
        self._thread.start()

    def _produce(self, cap: cv2.VideoCapture) -> None:
        try:
            next_t = time.perf_counter()
            while self._running:
                ok, frame = cap.read()
                if not ok or frame is None:
                    break

                with self._lock:
                    self._latest_frame = frame
                    self._frame_id += 1
                    self._cond.notify_all()

                next_t += self.interval
                sleep_s = next_t - time.perf_counter()
                if sleep_s > 0:
                    time.sleep(sleep_s)
                elif sleep_s < -self.interval:
                    next_t = time.perf_counter()
        finally:
            cap.release()
            with self._lock:
                self._eof = True
                self._running = False
                self._cond.notify_all()

    def current_frame_id(self) -> int:
        with self._lock:
            return self._frame_id

    def get_next_frame(self, last_seen_id: int, timeout: float = 5.0):
        deadline = time.perf_counter() + timeout
        with self._lock:
            while self._frame_id <= last_seen_id:
                if self._eof or not self._running:
                    return None, self._frame_id
                rem = deadline - time.perf_counter()
                if rem <= 0:
                    raise TimeoutError("Timeout menunggu frame dari virtual RTSP stream.")
                self._cond.wait(timeout=min(0.1, rem))
            return self._latest_frame.copy(), self._frame_id

    def stop(self) -> None:
        with self._lock:
            self._running = False
            self._cond.notify_all()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)


def sync_device(device: str) -> None:
    if "cuda" in device.lower() and torch.cuda.is_available():
        torch.cuda.synchronize()


def run_post_kalman_tracker(det_path: str, width: int, height: int, class_names: dict) -> None:
    print(f"\n=== POST-DETECTION KALMAN TRACKER (CPU) ===")
    print(f"Membaca deteksi dari : {det_path}")

    detections_by_frame = defaultdict(list)
    total_det_rows = 0
    max_frame_id = 0

    with open(det_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split(",")
            fid = int(parts[0])
            cls_id = int(parts[1])
            conf = float(parts[2])
            x1, y1, x2, y2 = map(float, parts[3:7])
            max_frame_id = max(max_frame_id, fid)
            detections_by_frame.setdefault(fid, [])
            if cls_id >= 0:
                detections_by_frame[fid].append({
                    "class_id": cls_id,
                    "class_name": class_names.get(cls_id, str(cls_id)),
                    "confidence": conf,
                    "bbox_xyxyn": [x1, y1, x2, y2],
                })
                total_det_rows += 1

    tracker = TrackerState(algorithm="kalman")
    tracker.configure(COUNTING_LINE)
    classes_list = [{"name": class_names.get(i, str(i))} for i in range(max(class_names.keys(), default=0) + 1)]
    dummy_img = np.empty((height, width, 1), dtype=np.uint8)
    noop_preview = lambda tracked, trails: {}

    frame_ids = sorted(detections_by_frame.keys()) if not max_frame_id else list(range(1, max_frame_id + 1))
    # Only evaluate frames that exist in det.txt (including empty processed frames recorded with cls_id=-1)
    recorded_frames = sorted(set(detections_by_frame.keys()))
    if not recorded_frames:
        print("Tidak ada frame deteksi untuk diproses tracker.")
        return

    t0 = time.perf_counter()
    status = {}
    for fid in recorded_frames:
        _, status = tracker.process("benchmark_det", dummy_img, detections_by_frame[fid], classes_list, noop_preview)
    elapsed_sec = time.perf_counter() - t0

    tracker_fps = len(recorded_frames) / elapsed_sec if elapsed_sec > 0 else 0.0
    counts = status.get("counts", [])
    total_crossed = sum(c.get("count", 0) for c in counts)

    print(f"Frames Tracked : {len(recorded_frames)} frames ({total_det_rows} deteksi bbox)")
    print(f"Tracker Time   : {elapsed_sec * 1000:.2f} ms")
    print(f"Tracker FPS    : {tracker_fps:.2f} FPS")
    print(f"Line Threshold : a={COUNTING_LINE.a}, b={COUNTING_LINE.b}, reverse={COUNTING_LINE.reverse}")
    print(f"Objek Lewat    : {total_crossed} total")
    for c in counts:
        print(f"  - Kelas {c['name']} (id={c['class_id']}): {c['count']}")


def main() -> None:
    if not os.path.exists(MODEL_PATH):
        raise FileNotFoundError(f"Model tidak ditemukan: {MODEL_PATH}")
    if not os.path.exists(VIDEO_PATH):
        raise FileNotFoundError(f"Video tidak ditemukan: {VIDEO_PATH}")

    stream = VirtualRtspStream(VIDEO_PATH, target_fps=STREAM_FPS)
    stream.open()

    print(f"Loading model : {MODEL_PATH}")
    print(f"Virtual RTSP  : {VIDEO_PATH} ({stream.width}x{stream.height}, {stream.total_frames} frames @ {STREAM_FPS:.0f} FPS fixed)")
    print(f"Device        : {DEVICE}")
    print(f"imgsz / conf  : {IMGSZ} / {CONF}")
    print(f"Detection Log : {DET_PATH}")

    model = YOLO(MODEL_PATH)
    model.to(DEVICE)
    class_names = dict(getattr(model, "names", {}) or {})

    loop_window = deque(maxlen=MOVING_AVG_WINDOW)
    infer_window = deque(maxlen=MOVING_AVG_WINDOW)
    processed = 0
    skipped = 0
    last_id = 0
    avg_fps = 0.0
    ma_fps = 0.0
    infer_fps = 0.0

    # Buka det.txt saat start benchmark, write tiap frame, dan close hanya setelah video selesai
    det_file = open(DET_PATH, "w", encoding="utf-8", buffering=65536)
    det_file.write("# frame_id,class_id,conf,x1n,y1n,x2n,y2n\n")

    try:
        with torch.inference_mode():
            print(f"\nWarmup ({WARMUP} iters)...")
            for _ in range(WARMUP):
                model.predict(stream.first_frame, imgsz=IMGSZ, conf=CONF, device=DEVICE, verbose=False)
            sync_device(DEVICE)

            stream.start()
            t_bench_start = time.perf_counter()
            last_tick = t_bench_start

            print(f"Benchmark running (window={MOVING_AVG_WINDOW}, selesai otomatis saat video habis)...")
            while True:
                frame, fid = stream.get_next_frame(last_id)
                if frame is None:
                    break
                if fid > last_id + 1:
                    skipped += (fid - last_id - 1)
                last_id = fid

                t0 = time.perf_counter()
                results = model.predict(frame, imgsz=IMGSZ, conf=CONF, device=DEVICE, verbose=False)
                sync_device(DEVICE)
                now = time.perf_counter()

                # Write bounding boxes frame ini ke det.txt tanpa menutup file
                boxes = results[0].boxes if results else None
                if boxes is not None and len(boxes) > 0:
                    xyxyn = boxes.xyxyn.cpu().numpy()
                    confs = boxes.conf.cpu().numpy()
                    clss = boxes.cls.cpu().numpy()
                    for b, cf, cl in zip(xyxyn, confs, clss):
                        det_file.write(f"{fid},{int(cl)},{float(cf):.4f},{float(b[0]):.6f},{float(b[1]):.6f},{float(b[2]):.6f},{float(b[3]):.6f}\n")
                else:
                    # Tandai frame yang diproses walau 0 deteksi agar tracker tahu frame ini tetap dievaluasi
                    det_file.write(f"{fid},-1,0,0,0,0,0\n")

                infer_ms = (now - t0) * 1000.0
                loop_ms = (now - last_tick) * 1000.0
                last_tick = now

                processed += 1
                loop_window.append(loop_ms)
                infer_window.append(infer_ms)

                total_elapsed = now - t_bench_start
                avg_fps = processed / total_elapsed if total_elapsed > 0 else 0.0
                avg_loop_ms = sum(loop_window) / len(loop_window)
                avg_infer_ms = sum(infer_window) / len(infer_window)
                ma_fps = 1000.0 / avg_loop_ms if avg_loop_ms > 0 else 0.0
                infer_fps = 1000.0 / avg_infer_ms if avg_infer_ms > 0 else 0.0

                print(
                    f"\r[Processed {processed:4d}/{stream.total_frames} | Skipped {skipped:4d}] "
                    f"FPS Avg: {avg_fps:5.2f} | MovingAvg: {ma_fps:5.2f} FPS | "
                    f"Model Infer: {infer_fps:6.2f} FPS ({avg_infer_ms:5.2f} ms)",
                    end="",
                    flush=True,
                )

            emitted = stream.current_frame_id()
            if emitted > last_id:
                skipped += (emitted - last_id)

        print("\n\n=== BENCHMARK DONE ===")
    except KeyboardInterrupt:
        print("\n\n=== BENCHMARK STOPPED (Ctrl+C) ===")
    finally:
        det_file.close()
        stream.stop()

    print(f"Total Emitted : {stream.current_frame_id()} / {stream.total_frames} frames")
    print(f"Processed     : {processed} frames")
    print(f"Skipped       : {skipped} frames")
    print(f"FPS Avg       : {avg_fps:.2f} FPS (MovingAvg: {ma_fps:.2f} FPS | Model Infer: {infer_fps:.2f} FPS)")

    # Setelah det.txt di-close, baru dibaca untuk post-detection Kalman Tracker
    run_post_kalman_tracker(DET_PATH, stream.width, stream.height, class_names)


if __name__ == "__main__":
    main()
