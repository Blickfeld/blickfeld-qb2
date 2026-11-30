import blickfeld_qb2


def stream_security_events() -> None:
    # Create token factory using an application key
    token_factory = blickfeld_qb2.TokenFactory(application_key_secret="application-key-for-qb2-xxxxxxxxx")
    # Open a secure connection to the sensor
    with blickfeld_qb2.Channel("qb2-xxxxxxxxx", token=token_factory) as channel:
        # Use Event service
        service = blickfeld_qb2.percept_processing.services.Event(channel)
        # Iterate over events stream and print them
        for response in service.stream():
            print("Event:", response.event)


stream_security_events()
