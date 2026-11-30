import blickfeld_qb2


def stream_zone_intrusion_details() -> None:
    # Create token factory using an application key
    token_factory = blickfeld_qb2.TokenFactory(
      application_key_secret="application-key-for-qb2-xxxxxxxxx"
    )
    # Open a secure connection to the sensor
    with blickfeld_qb2.Channel("qb2-xxxxxxxxx", token=token_factory) as channel:
        # Use Event service
        service = blickfeld_qb2.percept_processing.services.Event(channel)
        # Iterate over events stream
        for response in service.stream():
            event = response.event
            # Condition for checking start of the intrusion of any zone
            if event.security_zone_intrusion_started:
                zone_event = event.security_zone_intrusion_started
                print(f"Zone: {zone_event.zone_uuid}")
                print("Objects involved:")
                # Iterate over objects in intrusion zone and print their position
                for obj_id, obj in zone_event.state.object_based_security.objects.items():
                    pos = obj.pose.position
                    print(f" - ID {obj_id}: (x={pos.x:.2f}, y={pos.y:.2f}, z={pos.z:.2f})")


stream_zone_intrusion_details()
