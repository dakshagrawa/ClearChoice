# Standalone inert checkout fixtures

Fake static HTML only: no script, submission, merchant, network call, account data, or payment fields. Native checkbox/radios are inert synthetic choices; the `type="button"` Place order button has no action.

## Run

From this directory run `python3 server.py`, then open one of the fixed routes below. The server binds only to `127.0.0.1`; stop it with Ctrl+C. The corresponding files can also be opened directly for explicit local-file analysis. No fixture build is required.

| Loopback route | Matching file | What it exercises |
| --- | --- | --- |
| `http://127.0.0.1:8765/checkout` | `checkout.html` | Checkout with mock signals, including recurring billing. |
| `http://127.0.0.1:8765/checkout/zero` | `checkout-zero.html` | Recognized one-time checkout with no matching signals. |
| `http://127.0.0.1:8765/clean` | `clean.html` | Informational article, outside supported checkout context. |

The latter two exercise different outcomes: a recognized checkout with no matches is not the same as an unsupported page. Neither outcome certifies the page. Geometry observations measure rendered label area; they are not evidence of manipulation. Rich, offscreen, or ambiguous content may be missed, and fixture counts are not universal detector guarantees.

## Optional HTTPS in the disposable guest

If the approved guest handoff supplies a fixture-only certificate and matching temporary key, run `python3 server.py --port 8766 --cert CERT.pem --key KEY.pem` **inside that guest**. Use `https://127.0.0.1:8766` with the same three routes. The certificate must cover `127.0.0.1`, and the guest test client must verify that exact certificate. Stop if verification fails. Do not install trust on the host, bypass a certificate warning, or use a personal browser or certificate. The fixture directory and tester output must not contain the temporary key. HTTP remains the default; a failed TLS setup exits rather than switching to HTTP.

**Extension installation instructions: PENDING EXACT VERIFIED BUILD.** No ZIP/version/readiness claim. Extension wire behavior, native capability, and human acceptance remain unverified.
