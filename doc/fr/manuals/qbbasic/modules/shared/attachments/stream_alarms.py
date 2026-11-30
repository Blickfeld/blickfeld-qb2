import sys

import blickfeld_qb2
from blickfeld_qb2.betterproto import which_one_of


def describe(kind, event):
    if kind == "security_zone_intrusion_started":
        return f"Alarm in {event.state.generator_name}"
    if kind == "security_zone_intrusion_ended":
        return f"Alarm ended after {event.duration:.1f} s"
    return None


def stream_alarms(host, key=None):
    token = blickfeld_qb2.TokenFactory(application_key_secret=key) if key else None

    with blickfeld_qb2.Channel(host, token=token) as channel:
        events = blickfeld_qb2.percept_processing.services.Event(channel)

        for response in events.stream():
            line = describe(*which_one_of(response.event, "type"))
            if line:
                print(line)


if __name__ == "__main__":
    stream_alarms(*sys.argv[1:3])
