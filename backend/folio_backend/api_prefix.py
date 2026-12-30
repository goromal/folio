"""Serve the API under /folio/api as well as at the root.

The web UI lives at /folio/ on each machine's main site, next to other apps, so its
requests must stay under /folio/. The MCP server and other machines' folios keep
calling the root paths."""

API_PREFIX = "/folio/api"


class ApiPrefixMiddleware:
    """Raw ASGI, and outermost: the other middlewares match on root paths."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].startswith(API_PREFIX + "/"):
            scope = dict(scope, path=scope["path"][len(API_PREFIX):])
            raw = scope.get("raw_path")
            if raw:
                scope["raw_path"] = raw[len(API_PREFIX):]
        await self.app(scope, receive, send)
