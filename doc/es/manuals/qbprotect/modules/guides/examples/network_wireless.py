import blickfeld_qb2
from grpclib import GRPCError

token_factory = blickfeld_qb2.TokenFactory(application_key_secret="application-key-for-qb2-xxxxxxxxx")

with blickfeld_qb2.Channel(fqdn_or_ip="qb2-xxxxxxxxx", token=token_factory) as channel:
    service = blickfeld_qb2.system.services.Network(channel)

    # Create a new configuration
    configuration = blickfeld_qb2.system.config.Network()

    # Activate DHCP
    configuration.dhcp = True

    # Configure the wifi settings
    configuration.wireless.ssid = "your_wifi_ssid"
    configuration.wireless.password = "your_wifi_password"

    # Validate the wireless configuration: the sensor applies it shortly and returns to its current configuration.
    # It raises an error with the reason when the sensor gets no address or no gateway in the WiFi network.
    try:
        response = service.validate(config=configuration)
    except GRPCError as error:
        raise SystemExit(f"Validation failed: {error.message}") from None
    print("Addresses in the WiFi network:", response.status.active_config.manual.ipv4.ip)

    # Apply the configuration
    service.set_config(dhcp=configuration.dhcp, wireless=configuration.wireless)

    # The sensor is now reachable under one of the addresses of the validation
