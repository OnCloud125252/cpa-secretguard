#!/usr/bin/env python3
"""End-to-end test of the plugin in CLIProxyAPI with a mock model API.

Usage: run.py <plugin zip>

The zip is a plugin store archive, secretguard_<version>_<goos>_<goarch>.zip.
The test runs on that platform, with the CLIProxyAPI release for it. It
installs the plugin from the zip as the plugin store does, then runs check.py
against CLIProxyAPI across restarts, a missing key file, and a kill.

It needs Python 3.10 or later and no other tool, so it runs on Linux, macOS,
and Windows. The CLIProxyAPI download is checked against its checksums.txt and
kept in test/e2e/.cache.
"""
import hashlib
import os
import re
import shutil
import signal
import string
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

# v8.1.27 is the first CLIProxyAPI with plugin schema 13.
CPA_VERSION = "8.1.27"
CPA_RELEASE = f"https://github.com/router-for-me/CLIProxyAPI/releases/download/v{CPA_VERSION}"
# CLIProxyAPI names arm64 archives aarch64.
CPA_ARCH = {"amd64": "amd64", "arm64": "aarch64"}
EXTENSION = {"linux": ".so", "darwin": ".dylib", "windows": ".dll"}
CLIENT_KEY = "e2e-client-key"
MANAGEMENT_KEY = "e2e-management-key"
WINDOWS = os.name == "nt"
HERE = os.path.dirname(os.path.abspath(__file__))


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        for block in iter(lambda: file.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def get(url, key=None):
    """Returns the status and body of a GET, or 0 when nothing answers."""
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=5) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()
    except (urllib.error.URLError, OSError):
        return 0, b""


def wait(what, ready):
    for _ in range(60):
        if ready():
            return
        time.sleep(1)
    raise RuntimeError(f"{what} did not start")


def download(url, path):
    with urllib.request.urlopen(url, timeout=120) as response, open(path, "wb") as out:
        shutil.copyfileobj(response, out)


def cliproxyapi(goos, goarch):
    """Returns the path of the CLIProxyAPI binary for the platform."""
    extension = "zip" if goos == "windows" else "tar.gz"
    archive = f"CLIProxyAPI_{CPA_VERSION}_{goos}_{CPA_ARCH[goarch]}.{extension}"
    cache = os.path.join(HERE, ".cache", f"{CPA_VERSION}_{goos}_{goarch}")
    binary = os.path.join(cache, "cli-proxy-api" + (".exe" if goos == "windows" else ""))
    if os.path.isfile(binary):
        return binary
    os.makedirs(cache, exist_ok=True)
    archive_path = os.path.join(cache, archive)
    checksums_path = os.path.join(cache, "checksums.txt")
    print(f"--- download CLIProxyAPI {CPA_VERSION} for {goos}/{goarch}")
    download(f"{CPA_RELEASE}/{archive}", archive_path)
    download(f"{CPA_RELEASE}/checksums.txt", checksums_path)
    with open(checksums_path) as file:
        expected = {name.lstrip("*"): digest for digest, name in (line.split() for line in file if line.strip())}
    if expected.get(archive) != sha256(archive_path):
        sys.exit(f"{archive} does not match checksums.txt")
    name = os.path.basename(binary)
    # A temporary name, so an interrupted run never leaves a cut binary that
    # later runs reuse.
    partial = binary + ".partial"
    if extension == "zip":
        with zipfile.ZipFile(archive_path) as zipped:
            with zipped.open(name) as source, open(partial, "wb") as out:
                shutil.copyfileobj(source, out)
    else:
        with tarfile.open(archive_path) as tarred:
            with tarred.extractfile(name) as source, open(partial, "wb") as out:
                shutil.copyfileobj(source, out)
    os.chmod(partial, 0o755)
    os.replace(partial, binary)
    os.remove(archive_path)
    return binary


def install(plugin_zip, plugins_dir):
    """Installs the plugin as the plugin store does, and returns goos and goarch."""
    match = re.fullmatch(r"secretguard_(.+)_(linux|darwin|windows)_(amd64|arm64)\.zip", os.path.basename(plugin_zip))
    if not match:
        sys.exit(f"{plugin_zip} is not named secretguard_<version>_<goos>_<goarch>.zip")
    version, goos, goarch = match.groups()
    library = "secretguard" + EXTENSION[goos]
    with zipfile.ZipFile(plugin_zip) as zipped:
        names = zipped.namelist()
        if names != [library]:
            sys.exit(f"{plugin_zip} must hold only {library}, holds {names}")
        target = os.path.join(plugins_dir, goos, goarch, f"secretguard-v{version}{EXTENSION[goos]}")
        os.makedirs(os.path.dirname(target))
        with zipped.open(library) as source, open(target, "wb") as out:
            shutil.copyfileobj(source, out)
    return goos, goarch


class Host:
    """CLIProxyAPI with the plugin, run from the test directory."""

    def __init__(self, binary, work):
        self.binary = binary
        self.work = work
        self.log = open(os.path.join(work, "cpa.log"), "ab")
        self.process = None

    def start(self):
        # A new process group lets stop() send Ctrl+Break to CLIProxyAPI only.
        flags = subprocess.CREATE_NEW_PROCESS_GROUP if WINDOWS else 0
        self.process = subprocess.Popen([self.binary, "-config", os.path.join("data", "config.yaml")],
                                        cwd=self.work, stdout=self.log, stderr=subprocess.STDOUT,
                                        creationflags=flags)

        # Ready means the model route exists and the plugin is registered.
        def ready():
            if self.process.poll() is not None:
                raise RuntimeError(f"CLIProxyAPI exited with {self.process.returncode}")
            status, models = get("http://127.0.0.1:18317/v1/models", CLIENT_KEY)
            if status != 200 or b'"mock-model"' not in models:
                return False
            status, _ = get("http://127.0.0.1:18317/v0/management/secretguard/status", MANAGEMENT_KEY)
            return status == 200

        wait("CLIProxyAPI with the plugin", ready)

    def stop(self):
        """Stops CLIProxyAPI the way a user does, so the plugin gets its shutdown call."""
        # Go reports Ctrl+Break as os.Interrupt, the signal that CLIProxyAPI waits for.
        self.process.send_signal(signal.CTRL_BREAK_EVENT if WINDOWS else signal.SIGTERM)
        try:
            self.process.wait(timeout=60)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
            raise RuntimeError("CLIProxyAPI did not stop")

    def kill(self):
        self.process.kill()
        self.process.wait()

    def close(self):
        if self.process and self.process.poll() is None:
            self.kill()
        self.log.close()


def check(work, mode):
    print(f"--- check {mode}", flush=True)
    result = subprocess.run([sys.executable, os.path.join(HERE, "check.py"), mode],
                            env={**os.environ, "E2E_DIR": work})
    return result.returncode == 0


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    plugin_zip = os.path.abspath(sys.argv[1])
    work = tempfile.mkdtemp(prefix="secretguard-e2e-")
    try:
        for name in ("data", "received", "webhooks", "secrets", "auths"):
            os.makedirs(os.path.join(work, name))
        goos, goarch = install(plugin_zip, os.path.join(work, "plugins"))
        binary = cliproxyapi(goos, goarch)
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise

    key_file = os.path.join(work, "secrets", "key")
    config_path = os.path.join(work, "data", "config.yaml")
    with open(os.path.join(HERE, "config.yaml")) as file:
        template = string.Template(file.read())
    # Forward slashes keep Windows paths plain in YAML.
    with open(config_path, "w") as file:
        file.write(template.substitute(auth_dir=os.path.join(work, "auths").replace("\\", "/"),
                                       key_file=key_file.replace("\\", "/")))
    # A throwaway key for this test only.
    with open(key_file, "w") as file:
        file.write(os.urandom(32).hex() + "\n")

    mock = subprocess.Popen([sys.executable, os.path.join(HERE, "mock_upstream.py"), os.path.join(work, "received"),
                             os.path.join(work, "webhooks")])
    host = Host(binary, work)
    ok = True
    try:
        wait("The mock model API", lambda: get("http://127.0.0.1:19999/v1/models")[0] == 200)
        host.start()
        ok &= check(work, "normal")

        # A key file that cannot be read must block every request.
        print("--- restart with a missing key file")
        host.stop()
        os.remove(key_file)
        host.start()
        ok &= check(work, "broken-key")

        # Without key_file, as after a plugin store install, the plugin makes its
        # own key in the plugin data directory and keeps it across restarts.
        print("--- restart without key_file")
        host.stop()
        with open(config_path) as file:
            lines = [line for line in file if "key_file:" not in line]
        with open(config_path, "w") as file:
            file.writelines(lines)
        host.start()
        ok &= check(work, "own-key")
        print("--- restart with the same own key")
        host.stop()
        host.start()
        ok &= check(work, "own-key-again")

        # A kill gives the plugin no shutdown call. The next start must record
        # an unclean stop from the last checkpoint.
        print("--- kill and start again")
        host.kill()
        host.start()
        ok &= check(work, "after-kill")
    except RuntimeError as error:
        print(f"FAIL {error}")
        ok = False
    finally:
        host.close()
        mock.kill()
        mock.wait()
        log = os.path.join(work, "cpa.log")
        kept = os.path.join(tempfile.gettempdir(), f"secretguard-e2e-{goos}-{goarch}.log")
        shutil.copyfile(log, kept)
        # Keep the log only: the rest holds test keys and recorded requests.
        shutil.rmtree(work, ignore_errors=True)
        print(f"logs: {kept}")
    if not ok:
        with open(kept, errors="replace") as file:
            lines = file.readlines()
        print("--- plugin lines of the CLIProxyAPI log")
        print("".join(line for line in lines if "pluginhost" in line)[-8000:])
        print("--- last lines of the CLIProxyAPI log")
        print("".join(lines[-20:]))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
