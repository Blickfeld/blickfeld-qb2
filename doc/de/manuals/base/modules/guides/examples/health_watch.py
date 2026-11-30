import blickfeld_qb2

token_factory = blickfeld_qb2.TokenFactory(application_key_secret="application-key-for-qb2-xxxxxxxxx")

# Open a secure and authenticated connection to the sensor
with blickfeld_qb2.Channel(fqdn_or_ip="qb2-xxxxxxxxx", token=token_factory) as channel:
    service = blickfeld_qb2.diagnostics.services.Health(channel)

    for i, response in enumerate(service.watch()):
        # Print the state of the sensor and why it is not OK
        print(response.health.state, response.health.state_reason)
        if i == 2:
            break
