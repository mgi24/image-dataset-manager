from collections import deque
from colorsys import hsv_to_rgb
from functools import cache
from itertools import count
from math import hypot
from threading import Lock
from typing import Annotated

import numpy as np
from pydantic import BaseModel, Field, model_validator
from nodes.kalman_tracker import update_kalman


Coordinate = Annotated[float, Field(ge=0, le=1)]


class CountingLine(BaseModel):
    a: tuple[Coordinate, Coordinate]
    b: tuple[Coordinate, Coordinate]
    reverse: bool = False

    @model_validator(mode="before")
    @classmethod
    def read_saved_left_line(cls, data):
        if isinstance(data, dict) and "left" in data:
            return data["left"]
        return data

    @model_validator(mode="after")
    def check_length(self):
        if hypot(self.b[0] - self.a[0], self.b[1] - self.a[1]) < 0.01:
            raise ValueError("Panjang garis minimal 1% dari area preview.")
        return self


DEFAULT_LINE = {"a": (0.5, 0.1), "b": (0.5, 0.9)}
_bytetrack_lock = Lock()


def track_color(track_id):
    rgb = hsv_to_rgb((track_id * 0.61803398875) % 1, .82, 1)
    return tuple(round(channel * 255) for channel in reversed(rgb))


@cache
def _motion_tracker_type():
    from ultralytics.trackers.byte_tracker import BYTETracker

    class MotionByteTracker(BYTETracker):
        def get_dists(self, tracks, detections):
            costs = super().get_dists(tracks, detections)
            if costs.size == 0:
                return costs

            predicted = np.asarray([track.xywh for track in tracks])
            observed = np.asarray([detection.xywh for detection in detections])
            offsets = predicted[:, None, :2] - observed[None, :, :2]
            distance = np.linalg.norm(offsets, axis=2) / self.motion_radius
            size_ratio = observed[None, :, 2:] / np.maximum(predicted[:, None, 2:], 1)
            similar_size = ((size_ratio >= 0.4) & (size_ratio <= 2.5)).all(axis=2)
            recent = np.asarray([self.frame_id - track.frame_id <= 3 for track in tracks])
            nearby = (distance <= 1) & similar_size & recent[:, None]
            # A fast object can move farther than its box width between processed frames.
            return np.where(nearby, np.minimum(costs, 0.65 + 0.04 * distance), costs)

    return MotionByteTracker


def _update_bytetrack(tracker, rows, shape):
    from ultralytics.engine.results import Boxes
    from ultralytics.trackers.basetrack import BaseTrack
    from ultralytics.utils import ROOT, YAML, IterableSimpleNamespace

    boxes = Boxes(np.array(rows, dtype=np.float32).reshape(-1, 6), shape)
    with _bytetrack_lock:
        if tracker is None:
            args = IterableSimpleNamespace(**YAML.load(ROOT / "cfg" / "trackers" / "bytetrack.yaml"))
            # Keep IoU-only matching available for ByteTrack's low-confidence pass.
            args.fuse_score = False
            # Older Ultralytics releases reset a shared ID counter in the constructor.
            previous_id = getattr(BaseTrack, "_count", None)
            tracker = _motion_tracker_type()(args)
            tracker.motion_radius = 0.16 * hypot(*shape)
            if previous_id is not None:
                BaseTrack._count = previous_id
        tracker.update(boxes)
        return tracker, tracker.tracked_stracks + tracker.lost_stracks, tracker.tracked_stracks


def _annotation_box(annotation, width, height):
    box = annotation.get("bbox_xyxyn")
    if box is None:
        coords = annotation.get("coords", [])
        if annotation.get("is_segment", len(coords) > 4):
            if len(coords) < 6 or len(coords) % 2:
                return None
            x, y = coords[0::2], coords[1::2]
            box = min(x), min(y), max(x), max(y)
        elif len(coords) >= 4:
            x, y, w, h = coords[:4]
            box = x - w / 2, y - h / 2, x + w / 2, y + h / 2
        else:
            return None
    x1, y1, x2, y2 = np.clip(box, 0, 1)
    if not np.isfinite(box).all() or x1 >= x2 or y1 >= y2:
        return None
    return x1 * width, y1 * height, x2 * width, y2 * height


class TrackerState:
    def __init__(self, algorithm="bytetrack"):
        self.algorithm = algorithm
        self.update_tracks = update_kalman if algorithm == "kalman" else _update_bytetrack
        self.lock = Lock()
        self.line = CountingLine.model_validate(DEFAULT_LINE)
        self.counts = {}
        self.observations = {}
        self.trails = {}
        self.class_names = {}
        self.sequence = None
        self.trackers = {}
        self.track_ids = {}
        self.next_id = count(1)
        self.version = 0
        self.preview = {}

    def configure(self, line):
        with self.lock:
            if self.line != line:
                self.observations = {
                    track_id: observation for track_id, observation in self.observations.items()
                    if observation[-1]
                }
            self.line = line

    def status(self):
        with self.lock:
            return self._status()

    def reset_counts(self):
        with self.lock:
            self.counts.clear()
            self.observations.clear()
            self.version += 1
            return self._status()

    def _status(self):
        return {
            **self.preview,
            "version": self.version,
            "counts": [
                {"class_id": class_id, "name": name, "count": self.counts.get(class_id, 0)}
                for class_id, name in sorted(self.class_names.items())
            ],
        }

    def _check_crossings(self, track_id, class_id, x, y):
        line = self.line
        ax, ay = line.a
        dx, dy = line.b[0] - ax, line.b[1] - ay
        # The preview arrow points from negative to positive signed distance.
        direction = -1 if line.reverse else 1
        distance = direction * (dx * (y - ay) - dy * (x - ax)) / hypot(dx, dy)
        if abs(distance) < 0.002:
            return
        old_x, old_y, old_distance, counted = self.observations.get(track_id, (x, y, distance, False))
        if not counted and old_distance < 0 < distance:
            t = -old_distance / (distance - old_distance)
            cross_x = old_x + t * (x - old_x)
            cross_y = old_y + t * (y - old_y)
            projection = ((cross_x - ax) * dx + (cross_y - ay) * dy) / (dx * dx + dy * dy)
            if 0 <= projection <= 1:
                self.counts[class_id] = self.counts.get(class_id, 0) + 1
                counted = True
        self.observations[track_id] = x, y, distance, counted

    def process(self, sequence, image, annotations, classes, publish_preview):
        height, width = image.shape[:2]
        sequence = (sequence, width, height)
        with self.lock:
            if sequence != self.sequence:
                self.sequence = sequence
                self.trackers.clear()
                self.track_ids.clear()
                self.observations.clear()
                self.trails.clear()

            tracked = [dict(anno, track_id=None) for anno in annotations]
            groups = {}
            for i, anno in enumerate(tracked):
                class_id = anno.get("class_id", 0)
                class_info = classes[class_id] if 0 <= class_id < len(classes) else {}
                self.class_names[class_id] = class_info.get("name") or anno.get("class_name") or f"Class {class_id}"
                box = _annotation_box(anno, width, height)
                if box is not None:
                    conf = anno.get("confidence")
                    groups.setdefault(class_id, []).append((i, (*box, 1.0 if conf is None else conf, class_id)))

            active_ids = {}
            visible_trails = {}
            for class_id in sorted(self.trackers.keys() | groups.keys()):
                detections = groups.get(class_id, [])
                rows = [row for _, row in detections]
                tracker, live, observed = self.update_tracks(self.trackers.get(class_id), rows, (height, width))
                if live:
                    self.trackers[class_id] = tracker
                else:
                    self.trackers.pop(class_id, None)

                for track in live:
                    key = (class_id, track.track_id)
                    active_ids[key] = self.track_ids[key] if key in self.track_ids else next(self.next_id)

                for track in observed:
                    if track.frame_id != tracker.frame_id:
                        continue
                    track_id = active_ids[(class_id, track.track_id)]
                    annotation_index, (x1, y1, x2, y2, _, _) = detections[int(track.idx)]
                    center = ((x1 + x2) / (2 * width), (y1 + y2) / (2 * height))
                    if track_id not in self.trails:
                        self.trails[track_id] = deque(maxlen=60)
                    trail = self.trails[track_id]
                    trail.append(center)
                    # A tentative track's first center can seed a crossing when its next detection confirms the ID.
                    self._check_crossings(track_id, class_id, *center)
                    if track.is_activated:
                        tracked[annotation_index]["track_id"] = track_id
                        visible_trails[track_id] = trail

            self.track_ids = active_ids
            live_ids = set(active_ids.values())
            self.observations = {key: value for key, value in self.observations.items() if key in live_ids}
            self.trails = {key: value for key, value in self.trails.items() if key in live_ids}

            self.preview = {
                **publish_preview(tracked, visible_trails),
                "width": width,
                "height": height,
                "track_count": sum(anno["track_id"] is not None for anno in tracked),
            }
            self.version += 1
            return tracked, self._status()
