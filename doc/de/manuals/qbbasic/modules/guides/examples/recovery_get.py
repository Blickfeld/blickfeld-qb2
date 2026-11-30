import blickfeld_qb2

def get_recovery_state() -> None:
    # Create token factory using an application key
    token_factory = blickfeld_qb2.TokenFactory(
      application_key_secret="application-key-for-qb2-xxxxxxxxx"
      )

    # Open a secure connection to the sensor
    with blickfeld_qb2.Channel("qb2-xxxxxxxxx", token=token_factory) as channel:
        # Use recovery service
        service = blickfeld_qb2.hardware.services.Recovery(channel)

        # Get the information from the recovery service
        response = service.get()

        # Print the response
        print(response)

get_recovery_state()
