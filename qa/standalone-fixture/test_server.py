#!/usr/bin/python3
"""Standalone fixture check: exact inert file/HTTP identities, no browser or product reads."""
import hashlib
import http.client
from contextlib import closing
from html.parser import HTMLParser
import importlib.util
import os
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parent
EXPECTED = {"checkout.html": "4dd55fd2359f206841cf4b31e4076a54a5f9d2872296f5fd918a025540e66577",
            "clean.html": "7e51470ee5b6a04b943e0c95a21383d32c14d87060e3d180e86ba185d66bfa43"}
SPEC = importlib.util.spec_from_file_location("fixture_server", ROOT / "server.py")
server_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(server_module)


class InertMarkup(HTMLParser):
    def __init__(self):
        super().__init__()
        self.controls = []

    def handle_starttag(self, tag, attrs):
        assert tag in {'html', 'head', 'meta', 'title', 'style', 'body', 'main', 'h1', 'form', 'p', 'strong', 'label', 'input', 'fieldset', 'legend', 'button', 'aside'}
        assert all(key in {'lang', 'charset', 'name', 'content', 'type', 'checked', 'class', 'value'} for key, _ in attrs)
        a = dict(attrs)
        if tag == 'meta':
            assert a == {'charset': 'utf-8'} or (a.get('name') == 'viewport' and set(a) == {'name', 'content'})
        if tag in ('input', 'button'):
            self.controls.append((tag, a['type']))


def request(address, method, target):
    with closing(http.client.HTTPConnection(*address, timeout=2)) as connection:
        connection.request(method, target)
        response = connection.getresponse()
        return response.status, dict(response.getheaders()), response.read(32768)


class FixtureChecks(unittest.TestCase):
    def test_exact_inert_static_files(self):
        for name, expected in EXPECTED.items():
            body = (ROOT / name).read_bytes()
            self.assertEqual(hashlib.sha256(body).hexdigest(), expected)
            text = body.decode('utf-8')
            self.assertNotRegex(text, r'(?i)url\s*\(|@import')
            p = InertMarkup()
            p.feed(text)
            p.close()
            self.assertEqual(p.controls, [('input', 'checkbox'), ('input', 'radio'), ('input', 'radio'), ('button', 'button')] if name == 'checkout.html' else [])

    def test_http_serves_exact_files_from_unrelated_working_directory(self):
        former = Path.cwd()
        with tempfile.TemporaryDirectory(dir=ROOT) as empty:
            os.chdir(empty)
            try:
                with server_module.HTTPServer(('127.0.0.1', 0), server_module.Handler) as httpd:
                    address = httpd.server_address
                    self.assertEqual(address[0], '127.0.0.1')
                    worker = threading.Thread(target=httpd.serve_forever, kwargs={'poll_interval': .05})
                    worker.start()
                    try:
                        status, headers, _ = request(address, 'GET', '/')
                        self.assertEqual((status, headers.get('Location')), (302, '/checkout'))
                        for target, name in (('/checkout', 'checkout.html'), ('/clean', 'clean.html')):
                            status, headers, body = request(address, 'GET', target)
                            self.assertEqual(status, 200)
                            self.assertEqual(headers.get('X-Content-Type-Options'), 'nosniff')
                            self.assertEqual(headers.get('Content-Type'), 'text/html; charset=utf-8')
                            self.assertEqual(body, (ROOT / name).read_bytes())
                        status, headers, zero = request(address, 'GET', '/checkout/zero')
                        self.assertEqual(status, 200)
                        self.assertEqual(headers.get('X-Content-Type-Options'), 'nosniff')
                        self.assertEqual(headers.get('Content-Type'), 'text/html; charset=utf-8')
                        self.assertEqual(zero, (ROOT / 'checkout-zero.html').read_bytes())
                        text = zero.decode('utf-8')
                        self.assertNotRegex(text, r'(?i)url\s*\(|@import')
                        parser = InertMarkup()
                        parser.feed(text)
                        parser.close()
                        self.assertEqual(parser.controls, [('button', 'button')])
                        for target in ('/missing', '/checkout?test=1', '/clean.html', '/checkout/', '/checkout/zero/', '/checkout/zero?test=1', '/checkout-zero.html'):
                            self.assertEqual(request(address, 'GET', target)[0], 404)
                        for verb in ('POST', 'PUT', 'DELETE'):
                            self.assertEqual(request(address, verb, '/checkout')[0], 405)
                    finally:
                        httpd.shutdown()
                        worker.join(2)
                    self.assertFalse(worker.is_alive())
            finally:
                os.chdir(former)


class HttpsFixtureChecks(unittest.TestCase):
    def test_partial_tls_configuration_exits_before_serving(self):
        for flag in ('--cert', '--key'):
            runner = subprocess.run([sys.executable, '-I', '-S', '-B', str(ROOT / 'server.py'),
                                     '--port', '0', flag, 'unused.pem'], capture_output=True, timeout=3)
            self.assertEqual(runner.returncode, 2)
            self.assertIn(b'--cert and --key must be supplied together', runner.stderr)

    def test_tls_fails_closed_on_invalid_credentials(self):
        with tempfile.TemporaryDirectory() as scratch:
            invalid = Path(scratch) / 'invalid.pem'
            invalid.write_text('not a certificate', encoding='utf-8')
            runner = subprocess.run([sys.executable, '-I', '-S', '-B', str(ROOT / 'server.py'),
                                     '--port', '0', '--cert', str(invalid), '--key', str(invalid)],
                                    capture_output=True, timeout=3)
            self.assertEqual(runner.returncode, 2)
            self.assertIn(b'Fixture TLS setup failed', runner.stderr)
            self.assertNotIn(str(invalid).encode(), runner.stderr)

    def test_https_uses_verified_loopback_identity_and_exact_fixture_routes(self):
        with tempfile.TemporaryDirectory() as scratch:
            cert = Path(scratch) / 'cert.pem'
            key = Path(scratch) / 'key.pem'
            subprocess.run(['/usr/bin/openssl', 'req', '-config', os.devnull, '-x509', '-newkey', 'rsa:2048', '-nodes',
                            '-days', '1', '-subj', '/CN=fixture-only', '-addext', 'subjectAltName=IP:127.0.0.1',
                            '-keyout', str(key), '-out', str(cert)], check=True, timeout=8,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            pinned = ssl.create_default_context(cafile=str(cert))
            untrusted = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            self.assertTrue(pinned.check_hostname)
            self.assertEqual(pinned.verify_mode, ssl.CERT_REQUIRED)
            with server_module.create_server(0, cert=cert, key=key) as httpd:
                self.assertEqual(httpd.server_address[0], '127.0.0.1')
                worker = threading.Thread(target=httpd.serve_forever, kwargs={'poll_interval': .05})
                worker.start()
                try:
                    def https(method, path, context=pinned):
                        with closing(http.client.HTTPSConnection(*httpd.server_address, timeout=2,
                                                                 context=context)) as conn:
                            conn.request(method, path)
                            with conn.getresponse() as response:
                                return response.status, dict(response.getheaders()), response.read(32768)

                    with self.assertRaises(ssl.SSLCertVerificationError):
                        https('GET', '/checkout', untrusted)
                    for target, name in (('/checkout', 'checkout.html'), ('/checkout/zero', 'checkout-zero.html'),
                                         ('/clean', 'clean.html')):
                        status, headers, body = https('GET', target)
                        self.assertEqual(status, 200)
                        self.assertEqual(headers.get('Content-Type'), 'text/html; charset=utf-8')
                        self.assertEqual(hashlib.sha256(body).digest(), hashlib.sha256((ROOT / name).read_bytes()).digest())
                    for target in ('/missing', '/checkout?test=1', '/checkout-zero.html', '/key.pem'):
                        self.assertEqual(https('GET', target)[0], 404)
                    self.assertEqual(https('POST', '/checkout')[0], 405)
                finally:
                    httpd.shutdown()
                    worker.join(2)
                self.assertFalse(worker.is_alive())


if __name__ == '__main__':
    unittest.main()
