
#!/usr/bin/env python3
"""
Maunium Sticker Picker - Proxy Wrapper

Reuse the original sticker-import implementation.
Inject environment proxy settings into Telethon and aiohttp.

pip install "python-socks[asyncio]"
"""

import os
import sys
from urllib.parse import urlsplit, unquote


def get_proxy():
    """Get proxy URL from environment variables."""
    for name in (
        "ALL_PROXY", "all_proxy",
        "HTTPS_PROXY", "https_proxy",
        "HTTP_PROXY", "http_proxy",
    ):
        value = os.environ.get(name)
        if value:
            return name, value.strip()

    return None, None


def parse_proxy(proxy_url):
    """Convert proxy URL into Telethon proxy configuration."""

    if "://" not in proxy_url:
        proxy_url = "http://" + proxy_url

    parsed = urlsplit(proxy_url)

    scheme = parsed.scheme.lower()

    scheme = {
        "socks5h": "socks5",
        "socks4a": "socks4",
    }.get(scheme, scheme)

    if scheme not in ("http", "socks4", "socks5"):
        raise ValueError(f"Unsupported proxy scheme: {scheme}")

    if not parsed.hostname:
        raise ValueError("Invalid proxy URL: missing hostname")

    proxy = {
        "proxy_type": scheme,
        "addr": parsed.hostname,
        "port": parsed.port or (
            80 if scheme == "http" else 1080
        ),
        "rdns": True,
    }

    if parsed.username is not None:
        proxy["username"] = unquote(parsed.username)

    if parsed.password is not None:
        proxy["password"] = unquote(parsed.password)

    return proxy


def main():

    # 1. Read environment proxy
    proxy_name, proxy_url = get_proxy()

    proxy = parse_proxy(proxy_url) if proxy_url else None

    if proxy:
        try:
            import python_socks  # noqa: F401
        except ImportError:
            sys.exit(
                "Telethon proxy support requires python-socks:\n"
                "pip install 'python-socks[asyncio]'"
            )

        print(
            f"[Proxy] Telethon: {proxy['proxy_type']}://"
            f"{proxy['addr']}:{proxy['port']} "
            f"(from {proxy_name})"
        )
    else:
        print("[Proxy] Telethon: direct connection")

    # 2. Import original implementation
    from sticker import stickerimport

    # 3. Inject proxy into TelegramClient
    if proxy:
        OriginalTelegramClient = stickerimport.TelegramClient

        class ProxyTelegramClient(OriginalTelegramClient):

            def __init__(self, *args, **kwargs):
                kwargs.setdefault("proxy", proxy)
                super().__init__(*args, **kwargs)

        stickerimport.TelegramClient = ProxyTelegramClient

    # 4. Enable environment proxy for aiohttp
    from aiohttp import ClientSession as OriginalClientSession

    def ProxyClientSession(*args, **kwargs):
        kwargs.setdefault("trust_env", True)
        return OriginalClientSession(*args, **kwargs)

    stickerimport.matrix.ClientSession = ProxyClientSession

    print("[Proxy] aiohttp: trust_env=True")
    print("[Sticker] Starting original importer...\n")

    # 5. Run original CLI
    stickerimport.cmd()


if __name__ == "__main__":
    main()
