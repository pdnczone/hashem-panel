#!/usr/bin/env python3
"""Build hashem.sh from lib/*.sh.

hashem.sh is generated: edit the files in lib/ (joined in file-name order, byte
for byte, nothing added or removed) and run

    python3 tools/build_sh.py          # rewrite hashem.sh
    python3 tools/build_sh.py --check  # exit 1 when hashem.sh is stale (CI)

hashem.sh stays one committed file at the same path, so install.sh and the
updaters that fetch it from main or from a release see no difference.
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "lib"
OUT = ROOT / "hashem.sh"


def build() -> bytes:
    parts = sorted(SRC.glob("*.sh"))
    if not parts:
        sys.exit("no sources in " + str(SRC))
    return b"".join(p.read_bytes() for p in parts)


def main() -> int:
    data = build()
    if "--check" in sys.argv:
        if OUT.read_bytes() != data:
            print("hashem.sh is out of date: run python3 tools/build_sh.py", file=sys.stderr)
            return 1
        return 0
    OUT.write_bytes(data)
    OUT.chmod(0o755)
    return 0


if __name__ == "__main__":
    sys.exit(main())
