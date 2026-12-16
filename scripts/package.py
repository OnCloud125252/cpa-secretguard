#!/usr/bin/env python3
"""Packages a plugin build in the plugin store format.

Usage: package.py <library> <goos> <goarch> <out dir>

It writes <out dir>/secretguard_<version>_<goos>_<goarch>.zip, which holds only
secretguard.<so|dylib|dll> at the zip root, and a .sha256 file next to it in
sha256sum format. The release joins the .sha256 files into checksums.txt.
The zip has fixed times, so the same library always gives the same zip.
"""
import hashlib
import os
import re
import sys
import zipfile

EXTENSION = {"linux": ".so", "darwin": ".dylib", "windows": ".dll"}
ARCHITECTURES = ("amd64", "arm64")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def plugin_version():
    with open(os.path.join(ROOT, "gateway", "plugin.go")) as file:
        match = re.search(r'^const Version = "(.*)"$', file.read(), re.MULTILINE)
    if not match:
        sys.exit("gateway/plugin.go has no Version")
    return match.group(1)


def main():
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    library, goos, goarch, out_dir = sys.argv[1:]
    if goos not in EXTENSION or goarch not in ARCHITECTURES:
        sys.exit(f"unsupported platform {goos}/{goarch}")
    version = plugin_version()
    archive = f"secretguard_{version}_{goos}_{goarch}.zip"
    os.makedirs(out_dir, exist_ok=True)
    archive_path = os.path.join(out_dir, archive)

    entry = zipfile.ZipInfo("secretguard" + EXTENSION[goos], date_time=(1980, 1, 1, 0, 0, 0))
    entry.compress_type = zipfile.ZIP_DEFLATED
    entry.create_system = 3  # Unix, so the installer reads the mode below.
    entry.external_attr = (0o100755 & 0xFFFF) << 16
    with open(library, "rb") as file, zipfile.ZipFile(archive_path, "w") as zipped:
        zipped.writestr(entry, file.read())

    with open(archive_path, "rb") as file:
        digest = hashlib.sha256(file.read()).hexdigest()
    with open(archive_path + ".sha256", "w", newline="\n") as file:
        file.write(f"{digest}  {archive}\n")
    print(f"{digest}  {archive}")


if __name__ == "__main__":
    main()
