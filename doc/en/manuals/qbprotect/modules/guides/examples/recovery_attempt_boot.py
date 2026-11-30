import blickfeld_qb2

def attempt_boot_from_recovery() -> None:
    # Create token factory using an application key
    token_factory = blickfeld_qb2.TokenFactory(
      application_key_secret="application-key-for-qb2-xxxxxxxxx"
      )

    # Open a secure connection to the sensor
    with blickfeld_qb2.Channel("qb2-xxxxxxxxx", token=token_factory) as channel:
        # Use Recovery service
        service = blickfeld_qb2.hardware.services.Recovery(channel)

        # Call the service to attempt a boot into the existing firmware
        service.attempt_boot()

attempt_boot_from_recovery()
