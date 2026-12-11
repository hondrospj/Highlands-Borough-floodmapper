"""Check controlling crests, return flow, uncertainty and pixel co-location."""
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

import build as b


class Connectivity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.work = Path(cls.temp.name)
        subprocess.run(["c++","-std=c++17","-O2",str(b.HERE/"spill.cpp"),"-o",str(cls.work/"spill")],check=True)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def spill(self, terrain, seed=0, endpoints=None):
        terrain = np.asarray(terrain, dtype="<i2")
        tide = np.zeros(terrain.shape,np.uint8)
        tide.flat[seed] = 1
        terrain.tofile(self.work/"terrain.i16")
        tide.tofile(self.work/"boundary.u8")
        with patch.object(b.t,"SHAPE",terrain.shape):
            return np.array(b.solve(self.work,"test",endpoints or {}))

    def test_closed_wall_and_lower_opening(self):
        z = [[0,50,12],[0,50,12],[0,50,12]]
        self.assertEqual(self.spill(z)[1,2],50)
        z[2][1]=22
        self.assertEqual(self.spill(z)[1,2],22)

    def test_no_inland_or_corner_source(self):
        m=b.MISSING
        self.assertEqual(self.spill([[0,m],[m,0]])[1,1],b.UNREACHED)

    def test_freely_draining_slope_has_no_quantization_pond(self):
        bare = np.array([[0.03, 0.24, 0.31, 0.43, 0.61]])
        physical = b.traversal_tenths(bare, np.isfinite(bare), np.zeros(bare.shape, bool))
        lowest_outlet = self.spill(physical)
        np.testing.assert_array_equal(lowest_outlet, b.as_tenths(bare))

    def test_directional_outlet_below_barrier(self):
        z=[[0,72,15,22,18]]
        self.assertEqual(self.spill(z)[0,4],72)
        self.assertEqual(self.spill(z,endpoints={2:17})[0,4],22)
        self.assertEqual(self.spill(z,endpoints={2:1})[0,2],15)
        self.assertEqual(self.spill(z,endpoints={2:90})[0,2],72)

    def test_single_pixel_cannot_borrow_depth_through_wall(self):
        g=np.full((b.t.SIDE,b.t.SIDE),-1.)
        fill=np.full((b.t.SIDE,b.t.SIDE),100,dtype=np.int16)
        g[0,0], fill[0,0] = 3.,32
        outlet=np.full_like(fill,10)
        outlet[0,0]=31
        with patch.object(b.t,"PAD",0):
            arr=b.pool(g,[fill,outlet,fill,outlet],np.ones((1,1),dtype=bool))
        self.assertEqual(arr[0,0].tolist(),[30,32,31,32,31])


if __name__ == "__main__":
    unittest.main()
