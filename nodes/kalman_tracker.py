from itertools import count
from math import hypot

import cv2
import numpy as np


class KalmanTrack:
    def __init__(self, track_id, index, measurement, frame_id, motion_radius):
        self.track_id = track_id
        self.idx = index
        self.frame_id = frame_id
        self.is_activated = True
        self.size = measurement[2:]
        self.filter = cv2.KalmanFilter(4, 2)
        self.filter.transitionMatrix = np.array([
            [1, 0, 1, 0],
            [0, 1, 0, 1],
            [0, 0, 1, 0],
            [0, 0, 0, 1],
        ], dtype=np.float32)
        self.filter.measurementMatrix = np.eye(2, 4, dtype=np.float32)
        self.filter.statePost = np.array([*measurement[:2], 0, 0], dtype=np.float32).reshape(4, 1)
        noise = max(float(min(self.size)) * .15, 2.0)
        self.filter.measurementNoiseCov = np.eye(2, dtype=np.float32) * noise**2
        self.filter.errorCovPost = np.diag([noise**2, noise**2, (motion_radius / 2)**2, (motion_radius / 2)**2]).astype(np.float32)
        acceleration = np.array([[.5, 0], [0, .5], [1, 0], [0, 1]], dtype=np.float32)
        self.filter.processNoiseCov = (acceleration @ acceleration.T) * (motion_radius / 8)**2

    def predict(self):
        return self.filter.predict()[:2, 0].copy()

    def correct(self, index, measurement, frame_id):
        self.filter.correct(measurement[:2].reshape(2, 1))
        self.idx = index
        self.frame_id = frame_id
        self.size = measurement[2:]


class KalmanTracker:
    max_missed = 12

    def __init__(self, shape):
        self.tracks = []
        self.frame_id = 0
        self.next_id = count(1)
        self.motion_radius = .16 * hypot(*shape)

    def update(self, rows):
        import lap

        self.frame_id += 1
        self.tracks = [track for track in self.tracks if self.frame_id - track.frame_id <= self.max_missed + 1]
        boxes = np.asarray(rows, dtype=np.float32).reshape(-1, 6)[:, :4]
        measurements = np.column_stack(((boxes[:, :2] + boxes[:, 2:]) / 2, boxes[:, 2:] - boxes[:, :2]))
        predicted = np.asarray([track.predict() for track in self.tracks], dtype=np.float32).reshape(-1, 2)
        unmatched = set(range(len(measurements)))
        if len(predicted) and len(measurements):
            sizes = np.asarray([track.size for track in self.tracks])
            distance = np.linalg.norm(predicted[:, None, :] - measurements[None, :, :2], axis=2) / self.motion_radius
            ratios = measurements[None, :, 2:] / sizes[:, None, :]
            compatible = ((ratios >= .4) & (ratios <= 2.5)).all(axis=2)
            costs = np.where(compatible, distance + .12 * np.abs(np.log(ratios)).mean(axis=2), np.inf)
            _, matches, _ = lap.lapjv(costs, extend_cost=True, cost_limit=1.0)
            for track, index in zip(self.tracks, matches):
                if index >= 0:
                    track.correct(int(index), measurements[index], self.frame_id)
                    unmatched.discard(int(index))

        for index in sorted(unmatched):
            self.tracks.append(KalmanTrack(
                next(self.next_id), index, measurements[index], self.frame_id, self.motion_radius
            ))
        observed = [track for track in self.tracks if track.frame_id == self.frame_id]
        return self.tracks, observed


def update_kalman(tracker, rows, shape):
    if tracker is None:
        tracker = KalmanTracker(shape)
    live, observed = tracker.update(rows)
    return tracker, live, observed
