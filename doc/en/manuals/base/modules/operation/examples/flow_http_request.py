import json
import ssl
import sys
import urllib.request

import blickfeld_qb2
from blickfeld_qb2.base.grpc.device_ca_cert import ca_cert
from blickfeld_qb2.secure.services import Authentication, AuthenticationLoginRequestApplication


def sign_in(host, key):
    with blickfeld_qb2.Channel(host) as channel:
        application = AuthenticationLoginRequestApplication(key=key)
        return Authentication(channel).login(application=application).token


def send_to_flow(host, key, path, data):
    # Accept only a certificate signed by the device CA of Blickfeld, as blickfeld_qb2.Channel does
    tls = ssl.create_default_context(cadata=ca_cert)
    tls.check_hostname = False

    request = urllib.request.Request(
        f"https://{host}/flow/{path}",
        data=json.dumps(data).encode(),
        headers={
            "Content-Type": "application/json",
            "Cookie": f"Authorization=Bearer {sign_in(host, key)}",
        },
    )
    with urllib.request.urlopen(request, context=tls) as response:
        return json.loads(response.read())


if __name__ == "__main__":
    host, key = sys.argv[1:3]
    print(send_to_flow(host, key, "gate", {"open": True}))
