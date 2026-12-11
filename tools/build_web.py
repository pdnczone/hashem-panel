#!/usr/bin/env python3
"""Build panel/app.js from panel/web/src/*.js.

panel/app.js is generated: edit the files in panel/web/src/ (they are joined in
file-name order, byte for byte, nothing added or removed) and run

    python3 tools/build_web.py          # rewrite panel/app.js
    python3 tools/build_web.py --check  # exit 1 when panel/app.js is stale (CI)

The panel still embeds and serves the single file panel/app.js, so nothing
changes for a running server.
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "panel" / "web" / "src"
OUT = ROOT / "panel" / "app.js"


def build() -> bytes:
    parts = sorted(SRC.glob("*.js"))
    if not parts:
        sys.exit("no sources in " + str(SRC))
    return b"".join(p.read_bytes() for p in parts)


def main() -> int:
    data = build()
    if "--check" in sys.argv:
        if OUT.read_bytes() != data:
            print("panel/app.js is out of date: run python3 tools/build_web.py", file=sys.stderr)
            return 1
        return 0
    OUT.write_bytes(data)
    return 0


if __name__ == "__main__":
    sys.exit(main())
