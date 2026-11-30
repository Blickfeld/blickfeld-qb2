import blickfeld_qb2

# Two addresses, the gateway and two DNS servers
manual = blickfeld_qb2.system.config.NetworkStatic(
    ipv4=blickfeld_qb2.system.config.NetworkStaticIpv4(
        ip=["10.0.2.15/24", "10.0.2.43/24"],
        gateway="10.0.2.2",
        dns_server=["8.8.4.4", "8.8.8.8"],
    )
)

token_factory = blickfeld_qb2.TokenFactory(application_key_secret="application-key-for-qb2-xxxxxxxxx")

# Open a secure and authenticated connection to the sensor
with blickfeld_qb2.Channel(fqdn_or_ip="qb2-xxxxxxxxx", token=token_factory) as channel:
    service = blickfeld_qb2.system.services.Network(channel)

    # Set the configuration
    service.set_config(manual=manual)
