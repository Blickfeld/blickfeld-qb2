import sys

import blickfeld_qb2
from blickfeld_qb2.betterproto import which_one_of

TlsVehicle = blickfeld_qb2.percept_pipeline.config.ObjectClassTlsVehicle


def vehicle_class(vehicle):
    predicted = vehicle.model_classification.predicted_class.tls_vehicle
    name = TlsVehicle(predicted).name.removeprefix("TLS_VEHICLE_")
    return name.replace("_", " ").capitalize()


def describe(vehicle):
    speed = abs(vehicle.velocity) * 3.6
    size = vehicle.dimensions
    return f"{vehicle_class(vehicle)}: {speed:.0f} km/h, {size.x:.1f} x {size.y:.1f} x {size.z:.1f} m"


def stream_vehicles(host, key=None):
    token = blickfeld_qb2.TokenFactory(application_key_secret=key) if key else None

    with blickfeld_qb2.Channel(host, token=token) as channel:
        events = blickfeld_qb2.percept_processing.services.Event(channel)

        for response in events.stream():
            kind, event = which_one_of(response.event, "type")
            if kind == "traffic_vehicle_detected":
                print(describe(event.vehicle))


if __name__ == "__main__":
    stream_vehicles(*sys.argv[1:3])
