from email.message import Message
from types import SimpleNamespace
import unittest

from .http import Handler


class ProxyAddressTest(unittest.TestCase):
    def address(self, *addresses, trusted=True):
        request = SimpleNamespace(client_address=("127.0.0.1", 12345),
                                  server=SimpleNamespace(trusted_proxies={"127.0.0.1"} if trusted else set()),
                                  headers=Message())
        for address in addresses:
            request.headers["X-Real-IP"] = address
        request.headers["X-Forwarded-For"] = "192.0.2.23"
        return Handler.security_client_ip(request)

    def test_explicit_peer_and_single_valid_address_required(self):
        self.assertEqual(self.address("2001:0db8::5"), "2001:db8::5")
        self.assertEqual(self.address("192.0.2.20"), "192.0.2.20")
        self.assertEqual(self.address("192.0.2.20", trusted=False), "127.0.0.1")
        for values in [(), ("192.0.2.1, 192.0.2.2",), ("192.0.2.1", "192.0.2.2"), ("invalid",), ("fe80::1%name",)]:
            with self.subTest(values=values):
                self.assertEqual(self.address(*values), "127.0.0.1")
