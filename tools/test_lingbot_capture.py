"""Local CPU tests for the camera math and depth consistency filter."""
import unittest

import numpy as np
import torch

from lingbot_capture import crop_predictions, restore_portrait
from review_lingbot import agrees, cloud, unproject


class DepthCheck(unittest.TestCase):
    def test_crop_preserves_time_and_channels(self):
        depth = torch.arange(220*4*4).reshape(1, 220, 4, 4, 1)
        pred = {"depth": depth, "depth_conf": depth[..., 0] + 7}
        z, conf = crop_predictions(pred, 0, 1, 4, 2)
        self.assertEqual(z.shape, (220, 4, 2))
        np.testing.assert_array_equal(z, depth.numpy()[0, :, :, 1:3, 0])
        np.testing.assert_array_equal(z+7, conf)

    def test_landscape_restores_pose_and_image_together(self):
        pixels = np.arange(24).reshape(1, 4, 6)
        rotated = np.rot90(pixels, -1, (1, 2))
        k = np.array([[[5., 0, 2], [0, 6, 3], [0, 0, 1]]])
        pose = np.eye(3, 4)[None]
        pose[0, :, 3] = [-2, 1, 3]
        upright, lens, depth, conf = restore_portrait(pose, k, rotated, rotated)
        np.testing.assert_array_equal(depth, pixels)
        np.testing.assert_array_equal(conf, pixels)
        np.testing.assert_allclose(upright[0, :, 3], [1, 2, 3])
        np.testing.assert_allclose(lens[0], [[6, 0, 3], [0, 5, 2], [0, 0, 1]])

    def setUp(self):
        self.depth = np.ones((8, 8))
        self.k = np.array([[5., 0, 4], [0, 5, 4], [0, 0, 1]])
        self.pose = np.array([[0., 0, 1, 2], [0, 1, 0, 3], [-1, 0, 0, 4]])

    def test_c2w_direction_and_occlusion(self):
        pixels = np.array([[4., 4.], [2.5, 5.5]])
        xyz = unproject(pixels, np.ones(2), self.k, self.pose)
        np.testing.assert_allclose(xyz, [[3, 3, 4], [3, 3.3, 4.3]])
        ok, visible = agrees(xyz, self.depth, self.k, self.pose, .05)
        self.assertTrue(ok.all() and visible.all())
        ok, visible = agrees(xyz, self.depth * 1.2, self.k, self.pose, .05)
        self.assertTrue(visible.all() and not ok.any())
        _, visible = agrees(xyz - [2, 0, 0], self.depth, self.k, self.pose, .05)
        self.assertFalse(visible.any())

    def test_independent_view_required(self):
        z = np.stack([self.depth] * 3)
        frames = np.zeros((*z.shape, 3), np.uint8)
        points, _, scores = cloud(frames, z, z, [self.k]*3, [self.pose]*3, .05)
        self.assertEqual(len(points), 12)
        self.assertEqual(scores.min(), 1)
        z[1] *= 2
        points, _, scores = cloud(frames, z, z, [self.k]*3, [self.pose]*3, .05)
        self.assertEqual(len(points), 0)
        self.assertEqual(scores.max(), 0)


if __name__ == "__main__":
    unittest.main()
