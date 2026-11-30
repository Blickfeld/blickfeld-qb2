import blickfeld_qb2

token_factory = blickfeld_qb2.TokenFactory(application_key_secret="application-key-for-qb2-xxxxxxxxx")

# Open a secure and authenticated connection to the sensor
with blickfeld_qb2.Channel(fqdn_or_ip="qb2-xxxxxxxxx", token=token_factory) as channel:
    service = blickfeld_qb2.core_processing.services.PointCloud(channel)

    # Request a point cloud stream from the sensor
    for i, response in enumerate(service.stream()):

        # Extract a point cloud frame from the response
        frame = response.frame

        # Print the frame ID
        print("Received frame with ID:", frame.id)

        # Get 3 frames and stop
        if i == 2:
            break
