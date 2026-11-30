# Save the point cloud to file
o3d.io.write_point_cloud("demo.pcd", pcd)

# Visualize the point cloud
o3d.visualization.draw_geometries([pcd])
