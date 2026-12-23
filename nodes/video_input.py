from contextlib import contextmanager
from math import isfinite
import time

import cv2


VIDEO_EXTENSIONS = frozenset({".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".mpg", ".mpeg"})


@contextmanager
def open_video(path):
    capture = cv2.VideoCapture(str(path))
    try:
        if not capture.isOpened():
            raise ValueError("File video tidak bisa dibuka.")
        fps = capture.get(cv2.CAP_PROP_FPS)
        if not isfinite(fps) or fps <= 0:
            raise ValueError("FPS sumber video tidak bisa dibaca.")
        yield capture, fps
    finally:
        capture.release()


class VideoPlayback:
    def __init__(self, capture, fps):
        self.capture = capture
        self.fps = fps
        self.skipped_frames = 0

    def frames(self, should_stop, *, sequential=False):
        if sequential:
            index = 0
            while not should_stop():
                ok, frame = self.capture.read()
                if not ok or should_stop():
                    return
                yield index, frame
                index += 1
            return

        if should_stop():
            return
        ok, frame = self.capture.read()
        if not ok or should_stop():
            return
        started = time.monotonic()
        yield 0, frame

        index = 1
        while not should_stop():
            while True:
                if should_stop():
                    return
                elapsed = time.monotonic() - started
                remaining = index / self.fps - elapsed
                if remaining <= 0:
                    break
                time.sleep(min(remaining, 0.05))
            # Advance to the playhead without copying skipped frames to Python.
            due_index = max(index, int(elapsed * self.fps))
            while index < due_index:
                if should_stop() or not self.capture.grab():
                    return
                self.skipped_frames += 1
                index += 1

            ok, frame = self.capture.read()
            if not ok or should_stop():
                return
            yield index, frame
            index += 1
