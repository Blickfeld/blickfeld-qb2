import numpy as np
import open3d as o3d

# Create a point cloud object
pcd = o3d.geometry.PointCloud()

# Get the cartesian coordinates from the point cloud frame
pcd.points = o3d.utility.Vector3dVector(frame.binary.cartesian)

# Convert the intensity values to grey values, brightened and clipped to the range 0 to 1 of Open3D
grey = np.clip(frame.binary.photon_count / np.iinfo(np.uint16).max * 20, 0, 1)

# Open3D expects RGB colors, thus the same value is repeated for red, green and blue
pcd.colors = o3d.utility.Vector3dVector(np.repeat(grey, 3).reshape((-1, 3)))
