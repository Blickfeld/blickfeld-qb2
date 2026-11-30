import blickfeld_qb2
import math

scan_pattern = blickfeld_qb2.system.config.ScanPattern()

# Mirrors configuration for scan pattern trajectories
scan_pattern.vertical.field_of_view = 50 / 180 * math.pi
scan_pattern.vertical.scanlines_down = 36
scan_pattern.vertical.scanlines_up = 36

# Horizontal angle spacing for scanlines
scan_pattern.pulse.angle_spacing = 0.5 / 180 * math.pi

token_factory = blickfeld_qb2.TokenFactory(application_key_secret="application-key-for-qb2-xxxxxxxxx")

# Set scan pattern
with blickfeld_qb2.Channel(fqdn_or_ip="qb2-xxxxxxxxx", token=token_factory) as channel:
    service = blickfeld_qb2.system.services.ScanPattern(channel)
    service.set(scan_pattern=scan_pattern)
