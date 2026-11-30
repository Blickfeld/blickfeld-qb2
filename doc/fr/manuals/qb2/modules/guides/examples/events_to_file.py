import blickfeld_qb2


def log_events_to_file(filepath="events.log") -> None:
    # Create token factory using an application key
    token_factory = blickfeld_qb2.TokenFactory(application_key_secret="application-key-for-qb2-xxxxxxxxx")
    # Open a secure connection to the sensor
    with blickfeld_qb2.Channel("qb2-xxxxxxxxx", token=token_factory) as channel:
        service = blickfeld_qb2.percept_processing.services.Event(channel)
        # Line buffered: each event is in the file as soon as it is written
        with open(filepath, "w", buffering=1) as f:
            for response in service.stream():
                # Write each event as one line of JSON
                f.write(f"{response.event.to_json()}\n")


log_events_to_file()
