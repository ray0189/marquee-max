"""Dependency-free routing regression checks. These do not replace integration/browser tests."""
import ast
import __future__
import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock

ROOTS = [Path(__file__).parent]

class HttpError(Exception):
    def __init__(self, status, detail):
        self.status_code, self.detail = status, detail


def load(root):
    path = root / 'api/app/playback.py'
    tree = ast.parse(path.read_text())
    # Execute actual routing functions with isolated upstreams; no app services or credentials.
    tree.body = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    cfg = SimpleNamespace(torbox_relay_fallback=False)
    cache = {}
    async def get(k): return cache.get(k)
    async def setex(k, ttl, v): cache[k] = v
    tb = SimpleNamespace(name='torbox', embeds_secret=AsyncMock(return_value=False),
                         embeds_key=AsyncMock(return_value=False),
                         request_dl_raw=AsyncMock(return_value='https://cdn.example/video'))
    registry = SimpleNamespace(get=lambda _: tb, call=AsyncMock(return_value='https://cdn.example/video'))
    ns = dict(HTTPException=HttpError, cfg=cfg, asyncio=asyncio, json=json,
              mimetypes=__import__('mimetypes'), redis=SimpleNamespace(get=get, setex=setex),
              torbox=tb, registry=registry,
              security=SimpleNamespace(sign_media=lambda *a: 'signed', new_token=lambda: 'opaque'),
              parse=lambda *a: SimpleNamespace(to_dict=lambda: {'hdr': ['DV']}))
    exec(compile(tree, str(path), 'exec', flags=__future__.annotations.compiler_flag), ns)
    ns['locate'] = AsyncMock(return_value=({'id': 1, 'name': 'Film', 'provider': 'torbox'},
                                          {'id': 2, 'name': 'Film.mkv', 'size': 10**10}))
    return ns, tb, registry

class RoutingTests(unittest.IsolatedAsyncioTestCase):
    async def test_direct_routing_and_cache(self):
        for root in ROOTS:
            with self.subTest(version=root.name):
                ns, tb, registry = load(root)
                for _ in range(2):
                    result = await ns['play']('hash', None, None, 'direct', '203.0.113.9')
                    self.assertEqual(result['url'], 'https://cdn.example/video')
                    self.assertNotIn('proxy', result)
                    self.assertFalse(result['proxied'])
                call = tb.request_dl_raw if root.name == 'marquee-main' else registry.call
                self.assertEqual(call.await_count, 1)  # No second link or speculative transcode.
                self.assertEqual(call.await_args.args[-1], '203.0.113.9')
                await ns['play']('hash', None, None, 'direct', '203.0.113.10')
                self.assertEqual(call.await_count, 2)  # Separate viewer CDN cache.

    async def test_secret_blocked_and_relay_opt_in(self):
        for root in ROOTS:
            with self.subTest(version=root.name):
                ns, tb, _ = load(root)
                tb.embeds_secret.return_value = tb.embeds_key.return_value = True
                with self.assertRaises(HttpError) as err:
                    await ns['play']('hash', None, None, 'direct', '203.0.113.9')
                self.assertEqual(err.exception.detail['code'], 'DIRECT_LINK_UNAVAILABLE')
                ns['cfg'].torbox_relay_fallback = True
                result = await ns['play']('hash', None, None, 'direct', '203.0.113.9')
                self.assertEqual(result['url'], '/api/media/signed')
                self.assertTrue(result['proxied'])

    async def test_existing_relay_routes_block_before_io(self):
        for root in ROOTS:
            tree = ast.parse((root / 'api/app/routes/watch.py').read_text())
            for fn in tree.body:
                if not isinstance(fn, ast.AsyncFunctionDef) or fn.name not in ('media', 'hls_proxy'): continue
                with self.subTest(version=root.name, route=fn.name):
                    fn.decorator_list = []
                    for arg in fn.args.args: arg.annotation = None
                    ns = dict(cfg=SimpleNamespace(torbox_relay_fallback=False), HTTPException=HttpError)
                    exec(compile(ast.Module(body=[fn], type_ignores=[]), '<relay>', 'exec'), ns)
                    with self.assertRaises(HttpError) as err:
                        await ns[fn.name](*(['unused'] * len(fn.args.args)))
                    self.assertEqual(err.exception.detail['code'], 'MEDIA_RELAY_DISABLED')

if __name__ == '__main__': unittest.main(verbosity=2)
