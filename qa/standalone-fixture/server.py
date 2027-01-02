#!/usr/bin/env python3
"""Fixed-route loopback fixture server; never serves arbitrary files."""
import argparse
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import ssl

FIXTURE_ROOT = Path(__file__).resolve().parent
ROUTES = {"/checkout": "checkout.html", "/checkout/zero": "checkout-zero.html", "/clean": "clean.html"}
class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args): pass
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if self.path == "/":
            self.send_response(302); self.send_header("Location", "/checkout"); self.end_headers(); return
        name = ROUTES.get(path) if "?" not in self.path else None
        if not name: self.send_error(404); return
        try:
            body = (FIXTURE_ROOT / name).read_bytes()
        except OSError:
            self.send_error(404); return
        self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body))); self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers(); self.wfile.write(body)
    def do_POST(self): self.send_error(405); self.close_connection = True
    do_PUT = do_DELETE = do_POST


class TlsFixtureServer(HTTPServer):
    def __init__(self, address, context):
        self.context = context
        super().__init__(address, Handler)

    def get_request(self):
        connection, address = super().get_request()
        try:
            connection.settimeout(3)
            return self.context.wrap_socket(connection, server_side=True), address
        except OSError:
            connection.close()
            raise


def create_server(port, *, cert=None, key=None):
    if (cert is None) != (key is None):
        raise ValueError("--cert and --key must be supplied together")
    address = ("127.0.0.1", port)
    if cert is None:
        return HTTPServer(address, Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(certfile=cert, keyfile=key, password="")
    return TlsFixtureServer(address, context)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--cert", type=Path)
    parser.add_argument("--key", type=Path)
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("port must be in 0..65535")
    try:
        server = create_server(args.port, cert=args.cert, key=args.key)
    except ValueError as error:
        parser.error(str(error))
    except OSError:
        parser.error("Fixture TLS setup failed" if args.cert is not None else "Fixture listener setup failed")
    with server:
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
