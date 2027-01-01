"""Release-policy regressions; no Apple keychains, network, or real signing needed."""
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]


def load_script(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ROOT / f"scripts/{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


METADATA = load_script("release-metadata")
UPDATE_SIGNATURE = load_script("verify-update-signature")
RELEASE_CHECK = load_script("release-check/plan")
WORKFLOW = ROOT / ".github/workflows/release.yml"
DOWNLOAD_LINKS = ROOT / ".github/workflows/download-links.yml"


def step_script(name, path=WORKFLOW):
    """The shell of the first step in a workflow whose name starts with `name`."""
    workflow = path.read_text()
    start = workflow.index("        run: |\n", workflow.index(f"      - name: {name}")) + len("        run: |\n")
    lines = []
    for line in workflow[start:].splitlines():
        if line and not line.startswith("          "):
            break
        lines.append(line[10:])
    return "\n".join(lines)


class MetadataTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "src-tauri").mkdir()

    def declare(self, version):
        (self.root / "package.json").write_text(json.dumps({"version": version}))
        (self.root / "src-tauri/tauri.conf.json").write_text(json.dumps({"version": version}))
        (self.root / "src-tauri/Cargo.toml").write_text(f'[package]\nversion = "{version}"\n')

    def test_stable_prerelease_and_build_metadata(self):
        for version, prerelease in [
            ("1.0.0", "false"), ("1.0.0-alpha.3", "true"),
            ("1.0.0-rc.1+build.7", "true"), ("1.0.0+build-alpha", "false"),
        ]:
            with self.subTest(version=version):
                self.declare(version)
                with patch.object(METADATA.subprocess, "check_output", return_value="a" * 40 + "\n") as git:
                    result = METADATA.release_metadata("v" + version, self.root)
                self.assertEqual(result, {"commit": "a" * 40, "prerelease": prerelease})
                git.assert_called_once_with(["git", "rev-parse", "HEAD"], cwd=self.root, text=True)

    def test_invalid_or_injected_tags_are_rejected(self):
        for tag in ["main", "v1", "v01.0.0", "v1.0.0-alpha.01", "v1.0.0\nvalue=bad", "v1.0.0-$(id)", "../v1.0.0"]:
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                METADATA.release_metadata(tag, self.root)

    def test_every_version_must_agree(self):
        self.declare("1.0.0")
        (self.root / "src-tauri/tauri.conf.json").write_text('{"version":"1.0.1"}')
        with self.assertRaisesRegex(ValueError, "must match"):
            METADATA.release_metadata("v1.0.0", self.root)


class SigningTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.bin = Path(self.temp.name)
        mocks = {
            "codesign": '#!/bin/sh\nif [ "$1" = --verify ]; then exit "${VERIFY_EXIT:-0}"; fi\nprintf "%s\\n" "$MOCK_SIGNATURE"\n',
            "xcrun": '#!/bin/sh\nexit "${STAPLER_EXIT:-0}"\n',
            "spctl": '#!/bin/sh\nexit "${ASSESS_EXIT:-0}"\n',
        }
        for name, content in mocks.items():
            path = self.bin / name
            path.write_text(content)
            path.chmod(0o700)

    def verify(self, mode="adhoc", notarized="false", **overrides):
        env = {**os.environ, "PATH": str(self.bin) + os.pathsep + os.environ["PATH"],
               "MOCK_SIGNATURE": "Signature=adhoc", **overrides}
        return subprocess.run(
            ["bash", str(ROOT / "scripts/verify-macos-release.sh"), "Fixture.app", mode, notarized],
            env=env, capture_output=True, text=True, timeout=5,
        )

    def test_adhoc_is_never_labelled_notarized(self):
        result = self.verify(STAPLER_EXIT="99", ASSESS_EXIT="99")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "signing=adhoc\nnotarized=false\n")
        self.assertNotEqual(self.verify(notarized="true").returncode, 0)

    def test_signature_verification_failure_blocks_publication(self):
        result = self.verify(VERIFY_EXIT="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")

    def test_signing_modes_cannot_be_mislabelled(self):
        for mode, signature in [
            ("developer-id", "Signature=adhoc"),
            ("adhoc", "Authority=Developer ID Application: Example (EXAMPLE)"),
            ("developer-id", "Authority=Apple Development: Example (EXAMPLE)"),
        ]:
            with self.subTest(mode=mode, signature=signature):
                self.assertNotEqual(self.verify(mode, MOCK_SIGNATURE=signature).returncode, 0)

    def test_notarization_requires_both_ticket_and_gatekeeper_validation(self):
        signature = "Authority=Developer ID Application: Example (EXAMPLE)"
        for override in [{"STAPLER_EXIT": "1"}, {"ASSESS_EXIT": "1"}]:
            result = self.verify("developer-id", "true", MOCK_SIGNATURE=signature, **override)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
        result = self.verify("developer-id", "true", MOCK_SIGNATURE=signature)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "signing=developer-id\nnotarized=true\n")

    def test_developer_id_without_notarization_is_explicit(self):
        result = self.verify("developer-id", MOCK_SIGNATURE="Authority=Developer ID Application: Example (EXAMPLE)", STAPLER_EXIT="99")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "signing=developer-id\nnotarized=false\n")


class DmgTests(unittest.TestCase):
    CONTENTS = ("Galeon.app", "Applications", ".background/background.png", ".DS_Store")

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "bin").mkdir()
        mocks = {
            # `hdiutil attach DMG … -mountpoint DIR -quiet` copies the fixture volume.
            "hdiutil": '#!/bin/sh\n[ "$1" = attach ] && cp -R "$VOLUME/." "$7/"\n'
                       '[ "$1" = detach ] && find "$2" -mindepth 1 -delete\nexit 0\n',
            "xcrun": '#!/bin/sh\nexit "${STAPLER_EXIT:-0}"\n',
            "spctl": '#!/bin/sh\nexit "${ASSESS_EXIT:-0}"\n',
        }
        for name, content in mocks.items():
            path = self.root / "bin" / name
            path.write_text(content)
            path.chmod(0o700)

    def verify(self, notarized="false", missing=None, **overrides):
        volume = Path(tempfile.mkdtemp(dir=self.root))
        for item in self.CONTENTS:
            if item != missing:
                (volume / item).parent.mkdir(exist_ok=True)
                (volume / item).touch()
        env = {**os.environ, "PATH": f"{self.root / 'bin'}{os.pathsep}{os.environ['PATH']}",
               "VOLUME": str(volume), **overrides}
        return subprocess.run(
            ["bash", str(ROOT / "scripts/verify-dmg.sh"), "Fixture.dmg", notarized],
            env=env, capture_output=True, text=True, timeout=5,
        )

    def test_a_dmg_without_its_window_layout_is_refused(self):
        result = self.verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        for item in self.CONTENTS:
            with self.subTest(missing=item):
                result = self.verify(missing=item)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(item, result.stderr)

    def test_a_notarized_release_needs_a_notarized_dmg(self):
        self.assertEqual(self.verify("true").returncode, 0)
        for override in [{"STAPLER_EXIT": "1"}, {"ASSESS_EXIT": "1"}]:
            with self.subTest(override=override):
                self.assertNotEqual(self.verify("true", **override).returncode, 0)
                self.assertEqual(self.verify("false", **override).returncode, 0)

    def test_the_background_is_a_retina_image_of_the_window(self):
        config = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text())["bundle"]["macOS"]["dmg"]
        png = (ROOT / "src-tauri" / config["background"]).read_bytes()
        size = config["windowSize"]
        self.assertEqual(struct.unpack(">II", png[16:24]), (size["width"] * 2, size["height"] * 2))
        # 144 dpi (5669 px/m) makes Finder draw it at half size, sharp on Retina.
        density = png.index(b"pHYs") + 4
        self.assertEqual(struct.unpack(">IIB", png[density:density + 9]), (5669, 5669, 1))


class ProvenanceTests(unittest.TestCase):
    def test_linux_install_notes_keep_filenames_inside_code_spans(self):
        workflow = WORKFLOW.read_text()
        self.assertIn("### Install (Linux)", workflow)
        self.assertIn("release-linux", workflow)
        # Nested `./`$DEB`` closed the code span before the filename and shipped
        # broken apt/chmod copy. The command must expand inside one span.
        self.assertNotIn("./\\`$DEB", workflow)
        self.assertNotIn("./\\`$APPIMAGE", workflow)
        self.assertIn("sudo apt install ./$DEB", workflow)
        self.assertIn("chmod +x $APPIMAGE", workflow)
        self.assertIn("--bundles deb,appimage", workflow)
        self.assertIn("APPIMAGE_EXTRACT_AND_RUN", workflow)

    def test_release_ref_guard(self):
        workflow = WORKFLOW.read_text()
        guard_start = workflow.index("      - name: Require an annotated tag on main")
        guard = step_script("Require an annotated tag on main")
        self.assertLess(guard_start, workflow.index("run: python3 scripts/release-metadata.py"))
        self.assertIn("persist-credentials: false", workflow)
        with tempfile.TemporaryDirectory() as directory:
            git = Path(directory) / "git"
            git.write_text('''#!/bin/sh
case "$1" in
  cat-file) echo "${TAG_TYPE:-tag}" ;;
  rev-parse)
    if [ "$2" = HEAD ]; then echo head; else echo "${TAG_COMMIT:-head}"; fi ;;
  merge-base) exit "${ANCESTOR_EXIT:-0}" ;;
  *) exit 99 ;;
esac
''')
            git.chmod(0o700)
            base_env = {**os.environ, "PATH": directory + os.pathsep + os.environ["PATH"], "TAG": "v1.0.0"}
            for override, success in [({}, True), ({"TAG_TYPE": "commit"}, False), ({"TAG_COMMIT": "other"}, False), ({"ANCESTOR_EXIT": "1"}, False)]:
                with self.subTest(override=override):
                    result = subprocess.run(["bash", "-c", guard], env={**base_env, **override}, capture_output=True, text=True, timeout=5)
                    self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)


class UpdateSignatureTests(unittest.TestCase):
    @staticmethod
    def minisign(key_id, *extra):
        body = base64.b64encode(b"Ed" + key_id + bytes(32)).decode()
        return base64.b64encode("\n".join(["untrusted comment: test", body, *extra]).encode()).decode()

    def signature(self, key_id=b"A" * 8, version="1.0.0-alpha.12"):
        return self.minisign(key_id, f"trusted comment: timestamp:1\tfile:Galeon.app.tar.gz\tversion:{version}", "c2ln")

    def test_matching_key_and_version_are_accepted(self):
        UPDATE_SIGNATURE.verify(self.signature() + "\n", self.minisign(b"A" * 8), "v1.0.0-alpha.12")

    def test_a_key_installed_copies_do_not_know_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "does not match"):
            UPDATE_SIGNATURE.verify(self.signature(b"B" * 8), self.minisign(b"A" * 8), "v1.0.0-alpha.12")

    def test_a_signature_for_another_version_is_rejected(self):
        for version in ("1.0.0-alpha.1", "1.0.0-alpha.123"):
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, "not signed for"):
                UPDATE_SIGNATURE.verify(self.signature(version=version), self.minisign(b"A" * 8), "v1.0.0-alpha.12")


class UpdateFeedTests(unittest.TestCase):
    """Installed copies act on the feed unattended, so pin down who gets offered what."""

    RELEASES = [
        {"tagName": "update-feed", "publishedAt": "2027-09-09T00:00:00Z", "isPrerelease": True},
        {"tagName": "v1.1.0-alpha.1", "publishedAt": "2027-03-01T00:00:00Z", "isPrerelease": True},
        {"tagName": "v1.0.0", "publishedAt": "2027-02-01T00:00:00Z", "isPrerelease": False},
        {"tagName": "v1.0.0-rc.1", "publishedAt": "2027-01-01T00:00:00Z", "isPrerelease": True},
    ]

    PACKAGES = {"out": "Galeon.app.tar.gz", "out-windows": "Galeon-setup.exe", "out-linux": "Galeon.AppImage"}

    def publish(self, tag, releases=None):
        """Run the real workflow step against a fake `gh`; return the uploaded feeds."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "bin").mkdir()
            (root / "uploaded").mkdir()
            (root / "releases.json").write_text(json.dumps(self.RELEASES if releases is None else releases))
            for folder, package in self.PACKAGES.items():
                (root / folder).mkdir()
                (root / folder / f"{package}.sig").write_text(f"signature of {package}\n")
            gh = root / "bin/gh"
            gh.write_text('''#!/bin/bash
case "$1 $2" in
  "release list")
    while [ "$1" != --jq ]; do shift; done
    exec jq -r "$2" releases.json ;;
  "release upload")
    [ "$3" = update-feed ] || exit 98
    shift 3
    for file in "$@"; do [ "$file" = --clobber ] || cp "$file" uploaded/; done ;;
  *) exit 99 ;;
esac
''')
            gh.chmod(0o700)
            env = {**os.environ, "PATH": f"{root / 'bin'}{os.pathsep}{os.environ['PATH']}",
                   "TAG": tag, **dict(zip(("UPDATER", "SETUP", "APPIMAGE"), self.PACKAGES.values())),
                   "GITHUB_SERVER_URL": "https://github.com", "GITHUB_REPOSITORY": "example/galeon"}
            result = subprocess.run(["bash", "-c", step_script("Point the in-app update feed")],
                                    cwd=root, env=env, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return {path.name: json.loads(path.read_text()) for path in (root / "uploaded").iterdir()}

    def test_a_new_prerelease_is_not_offered_to_stable_builds(self):
        self.assertEqual(set(self.publish("v1.1.0-alpha.1")), {"prerelease.json"})

    def test_a_new_stable_release_is_offered_to_everyone(self):
        self.assertEqual(set(self.publish("v1.0.0", self.RELEASES[2:])), {"prerelease.json", "stable.json"})

    def test_rebuilding_the_current_stable_release_refreshes_only_its_own_feed(self):
        # A rebuild re-signs the archive, so the feed that names it must follow.
        self.assertEqual(set(self.publish("v1.0.0")), {"stable.json"})

    def test_rebuilding_an_old_release_leaves_the_feeds_alone(self):
        self.assertEqual(self.publish("v1.0.0-rc.1"), {})

    def test_the_first_prerelease_does_not_need_a_stable_one(self):
        self.assertEqual(set(self.publish("v1.0.0-rc.1", self.RELEASES[3:])), {"prerelease.json"})

    def test_each_platform_is_offered_its_own_package(self):
        feed = self.publish("v1.1.0-alpha.1")["prerelease.json"]
        mac, windows, linux = (
            {"url": f"https://github.com/example/galeon/releases/download/v1.1.0-alpha.1/{package}",
             "signature": f"signature of {package}"} for package in self.PACKAGES.values())
        self.assertEqual(feed["version"], "1.1.0-alpha.1")
        # The full bundle names keep a .deb from ever being offered an AppImage.
        self.assertEqual(feed["platforms"], {
            "darwin-aarch64": mac, "darwin-x86_64": mac,
            "windows-x86_64-nsis": windows, "linux-x86_64-appimage": linux})

    def test_the_build_never_sees_the_updater_key_on_windows_and_linux(self):
        jobs = WORKFLOW.read_text().split("  release-windows:")[1].split("  publish:")[0]
        for step in jobs.split("      - name: ")[1:]:
            self.assertEqual("secrets.TAURI_SIGNING" in step, step.startswith("Sign the in-app update"), step[:60])

    def test_only_notarized_builds_reach_the_feed(self):
        step = WORKFLOW.read_text().split("      - name: Point the in-app update feed")[1]
        self.assertIn("if: needs.release-macos.outputs.notarized == 'true'", step.split("run: |")[0])

    def test_the_app_reads_the_feeds_the_workflow_writes(self):
        source = (ROOT / "src-tauri/src/app_update.rs").read_text()
        for feed in ("stable.json", "prerelease.json"):
            self.assertIn(f"https://github.com/fiztoz/galeon/releases/download/update-feed/{feed}", source)
        updater = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text())["plugins"]["updater"]
        self.assertTrue(updater["pubkey"])
        self.assertIs(updater["requireSignedVersion"], True)

    def test_the_updater_shares_the_app_https_stack(self):
        # The updater enables no TLS feature itself (see Cargo.toml). With a second
        # reqwest in the tree it would have no HTTPS, and updates would stop working.
        lock = (ROOT / "src-tauri/Cargo.lock").read_text()
        self.assertEqual(lock.count('\nname = "reqwest"\n'), 1)


class ReleaseCheckTests(unittest.TestCase):
    """Which older version the release check expects to update itself."""

    @staticmethod
    def release(tag, day, prerelease=True, systems=("macos", "windows", "linux"), draft=False):
        assets = [{"name": f"Galeon_{tag[1:]}{RELEASE_CHECK.SIGNATURES[system]}"} for system in systems]
        return {"tag_name": tag, "published_at": f"2027-01-{day:02}T00:00:00Z",
                "prerelease": prerelease, "draft": draft, "assets": assets}

    def plan(self, tag, releases, **feeds):
        feeds = {f"{name}.json": version for name, version in feeds.items()}
        return RELEASE_CHECK.plan(tag, releases, feeds)

    def test_the_release_before_updates_itself_on_every_system(self):
        releases = [self.release("v1.0.0-rc.1", 1), self.release("v1.0.0-rc.2", 2), self.release("v1.0.0-rc.3", 3),
                    {**self.release("update-feed", 9), "assets": []}, self.release("v1.0.0-rc.4", 4, draft=True)]
        self.assertEqual(self.plan("v1.0.0-rc.3", releases, prerelease="1.0.0-rc.3"),
                         dict.fromkeys(("macos", "windows", "linux"), "v1.0.0-rc.2"))

    def test_a_version_without_in_app_updates_is_skipped(self):
        releases = [self.release("v1.0.0-rc.1", 1), self.release("v1.0.0-rc.2", 2, systems=["macos"]),
                    self.release("v1.0.0-rc.3", 3)]
        self.assertEqual(self.plan("v1.0.0-rc.3", releases, prerelease="1.0.0-rc.3"),
                         {"macos": "v1.0.0-rc.2", "windows": "v1.0.0-rc.1", "linux": "v1.0.0-rc.1"})
        self.assertEqual(self.plan("v1.0.0-rc.3", releases[2:], prerelease="1.0.0-rc.3"),
                         {"macos": "", "windows": "", "linux": ""})

    def test_a_stable_copy_is_not_expected_to_move_to_a_prerelease(self):
        releases = [self.release("v1.0.0-rc.1", 1), self.release("v1.0.0", 2, prerelease=False),
                    self.release("v1.1.0-alpha.1", 3)]
        self.assertEqual(self.plan("v1.1.0-alpha.1", releases, stable="1.0.0", prerelease="1.1.0-alpha.1")["macos"],
                         "v1.0.0-rc.1")
        self.assertEqual(self.plan("v1.0.0", releases[:2], stable="1.0.0", prerelease="1.0.0")["macos"], "v1.0.0-rc.1")

    def test_a_new_release_missing_from_its_feed_is_an_error(self):
        releases = [self.release("v1.0.0-rc.1", 1), self.release("v1.0.0-rc.2", 2)]
        for feeds in ({}, {"prerelease": "1.0.0-rc.1"}):
            with self.subTest(feeds=feeds), self.assertRaisesRegex(LookupError, "not 1.0.0-rc.2"):
                self.plan("v1.0.0-rc.2", releases, **feeds)
        # An older release is no longer offered, so only its installers are tested.
        self.assertEqual(set(self.plan("v1.0.0-rc.1", releases, prerelease="1.0.0-rc.2").values()), {""})

    def test_an_unpublished_tag_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "not a published release"):
            self.plan("v9.9.9", [self.release("v1.0.0", 1, prerelease=False)], stable="1.0.0")

    def test_a_release_without_a_signed_update_is_an_error(self):
        # A renamed package must not turn every update test into a silent skip.
        releases = [self.release("v1.0.0-rc.1", 1), self.release("v1.0.0-rc.2", 2, systems=["macos", "linux"])]
        with self.assertRaisesRegex(ValueError, "no signed update for windows"):
            self.plan("v1.0.0-rc.2", releases, prerelease="1.0.0-rc.2")

    def test_every_published_release_that_reaches_the_feed_is_checked(self):
        job = WORKFLOW.read_text().split("\n  check:\n")[1]
        self.assertIn("needs: [release-macos, publish]", job)
        self.assertIn("if: needs.release-macos.outputs.notarized == 'true'", job)
        self.assertIn("uses: ./.github/workflows/release-check.yml", job)
        self.assertNotIn("secrets", job)

    def test_the_transfer_check_uses_controls_the_app_has(self):
        # A rename would otherwise only show up after a release is public.
        source = "".join(path.read_text() for path in (ROOT / "src").rglob("*.tsx"))
        scripts = [(ROOT / "scripts/release-check" / name).read_text() for name in ("common.sh", "windows.ps1")]
        fields = [set(re.findall(r"\bs3-[a-z-]+", script)) for script in scripts]
        self.assertEqual(fields, [{"s3-region", "s3-bucket", "s3-endpoint", "s3-access-key", "s3-secret-key"}] * 2)
        for control in [f'id="{field}"' for field in fields[0]] + [
                '"Secret access key"', "'Connect'", ">Upload selected<", '"Refresh files"', ">Download<"]:
            self.assertIn(control, source)
        for script in scripts:
            for label in ("Connect", "Upload selected", "Refresh files", "Download", "Select $"):
                self.assertRegex(script, rf"""(?i)press (galeon )?['"]?{re.escape(label)}""")

    def test_the_transfer_check_notices_a_changed_or_missing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            for name, content in {"sent": "abc", "same": "abc", "changed": "abd", "empty": ""}.items():
                (Path(directory) / name).write_text(content)
            script = f'. "{ROOT}/scripts/release-check/common.sh"; same_file "$1" "$2"'
            for received, expected in {"same": 0, "changed": 1, "empty": 1, "missing": 1}.items():
                with self.subTest(received):
                    result = subprocess.run(["bash", "-c", script, "check", "sent", received], cwd=directory, timeout=10,
                                            env={**os.environ, "TAG": "v1.0.0", "RUNNER_ENVIRONMENT": "github-hosted"})
                    self.assertEqual(result.returncode, expected)

    def test_the_destructive_scripts_refuse_to_run_outside_ci(self):
        env = {key: value for key, value in os.environ.items() if key != "RUNNER_ENVIRONMENT"}
        for script in ("macos.sh", "linux.sh"):
            with self.subTest(script=script), tempfile.TemporaryDirectory() as directory:
                result = subprocess.run(["bash", str(ROOT / "scripts/release-check" / script)], cwd=directory,
                                        env={**env, "TAG": "v1.0.0", "FROM": ""}, capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertEqual(list(Path(directory).iterdir()), [])


class DownloadLinksTests(unittest.TestCase):
    """The README links are the front door: always the newest good release, never a mix."""

    PACKAGES = {"_universal.dmg": "Galeon-macOS.dmg", "_x64-setup.exe": "Galeon-Windows-x64.exe",
                "_amd64.AppImage": "Galeon-Linux-x64.AppImage", "_amd64.deb": "Galeon-Linux-x64.deb"}

    def release(self, tag, month, prerelease=True, draft=False, notarized=True):
        names = [f"Galeon_{tag[1:]}{suffix}" for suffix in self.PACKAGES]
        names += [f"Galeon_{tag[1:]}_universal.app.tar.gz"] + [f"Galeon_{tag[1:]}_universal.app.tar.gz.sig"] * notarized
        return {"tag_name": tag, "draft": draft, "prerelease": prerelease,
                "published_at": f"2027-{month:02}-01T00:00:00Z", "assets": [{"name": name} for name in names]}

    def update(self, releases, damage=lambda folder: None, latest_exists=True):
        """Run the real workflow steps against a fake `gh`; return the result and the new link files."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for folder in ("bin", "latest", "published"):
                (root / folder).mkdir()
            (root / "releases.json").write_text(json.dumps(releases))
            for release in releases:
                folder = root / "published" / release["tag_name"]
                folder.mkdir()
                lines = []
                for asset in release["assets"]:
                    content = f"{release['tag_name']} {asset['name']}".encode()
                    (folder / asset["name"]).write_bytes(content)
                    if not asset["name"].endswith(".sig"):
                        # Windows writes its line in binary mode, with `*`.
                        mode = "*" if asset["name"].endswith(".exe") else " "
                        lines.append(f"{hashlib.sha256(content).hexdigest()} {mode}./{asset['name']}\n")
                (folder / "SHA256SUMS").write_text("".join(lines))
                damage(folder)
            gh = root / "bin/gh"
            gh.write_text('''#!/bin/bash
case "$1 $2" in
  "api repos/example/galeon/releases?per_page=100") exec jq -r "$4" releases.json ;;
  "release download")
    from=published/$3 to=$5; shift 5
    while [ $# -gt 0 ]; do cp "$from"/$2 "$to/" || exit 1; shift 2; done ;;
  "release view") [ "$3" = latest ] && [ "$LATEST_EXISTS" = True ] ;;
  "release create") [ "$3 $4 $5" = "latest --prerelease --latest=false" ] && touch created ;;
  "release upload")
    [ "$3" = latest ] || exit 98
    shift 3
    for file in "$@"; do [ "$file" = --clobber ] || cp "$file" latest/; done ;;
  "release edit") [ "$3" = latest ] && printf %s "$5" > notes ;;
  *) exit 99 ;;
esac
''')
            gh.chmod(0o700)
            env = {**os.environ, "PATH": f"{root / 'bin'}{os.pathsep}{os.environ['PATH']}", "GH_REPO": "example/galeon",
                   "GITHUB_SERVER_URL": "https://github.com", "LATEST_EXISTS": str(latest_exists)}
            for step in ("Collect the newest release", "Replace the files"):
                result = subprocess.run(["bash", "-c", step_script(step, DOWNLOAD_LINKS)],
                                        cwd=root, env=env, capture_output=True, text=True, timeout=10)
                if result.returncode != 0:
                    break
            self.assertEqual((root / "created").exists(), result.returncode == 0 and not latest_exists)
            if (root / "notes").exists():
                self.assertIn(f"/releases/tag/{(root / 'tag').read_text().strip()})", (root / "notes").read_text())
            return result, {path.name: path.read_text() for path in (root / "latest").iterdir()}

    def assert_links_to(self, tag, releases, **options):
        result, files = self.update(releases, **options)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        manifest = files.pop("SHA256SUMS")
        self.assertEqual(files, {name: f"{tag} Galeon_{tag[1:]}{suffix}" for suffix, name in self.PACKAGES.items()})
        self.assertEqual(manifest, "".join(
            f"{hashlib.sha256(content.encode()).hexdigest()}  {name}\n"
            for name, content in ((name, files[name]) for name in self.PACKAGES.values())))

    def test_the_newest_prerelease_is_linked_until_there_is_a_stable_one(self):
        self.assert_links_to("v1.0.0-rc.2", [self.release("v1.0.0-rc.1", 1), self.release("v1.0.0-rc.2", 2)])

    def test_new_users_get_the_stable_release_over_a_newer_prerelease(self):
        self.assert_links_to("v1.0.1", [
            self.release("v1.1.0-alpha.1", 4), self.release("v1.0.1", 3, prerelease=False),
            self.release("v1.0.0", 2, prerelease=False)])

    def test_releases_people_should_not_get_are_skipped(self):
        self.assert_links_to("v1.0.0-rc.1", [
            self.release("v1.0.0-rc.1", 1), self.release("v1.0.0-rc.2", 2, draft=True),
            self.release("v1.0.0-rc.3", 3, notarized=False),
            {**self.release("latest", 9), "assets": [{"name": "Galeon-macOS.dmg"}]},
            {**self.release("update-feed", 9), "assets": []}])

    def test_the_fixed_release_is_created_once(self):
        self.assert_links_to("v1.0.0-rc.1", [self.release("v1.0.0-rc.1", 1)], latest_exists=False)

    def test_a_bad_release_leaves_the_links_alone(self):
        def unlisted(folder):
            manifest = folder / "SHA256SUMS"
            lines = manifest.read_text().splitlines(keepends=True)
            manifest.write_text("".join(line for line in lines if not line.endswith(".deb\n")))

        damages = {
            "changed file": lambda folder: next(folder.glob("*.exe")).write_text("changed"),
            "missing file": lambda folder: next(folder.glob("*.AppImage")).unlink(),
            "file without a checksum": unlisted}
        for name, damage in damages.items():
            with self.subTest(name):
                result, files = self.update([self.release("v1.0.0-rc.1", 1)], damage)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(files, {})

    def test_nothing_to_link_to_is_an_error(self):
        result, files = self.update([self.release("v1.0.0-rc.1", 1, notarized=False)])
        self.assertIn("no notarized release", result.stdout)
        self.assertEqual((result.returncode, files), (1, {}))

    def test_every_documented_link_exists(self):
        names = {*self.PACKAGES.values(), "SHA256SUMS"}
        linked = set()
        for document in (ROOT / "README.md", *(ROOT / "docs").glob("*.md")):
            found = re.findall(r"github\.com/fiztoz/galeon/releases/download/latest/([\w.-]*)", document.read_text())
            self.assertLessEqual(set(found), names, document.name)
            linked.update(found)
        self.assertEqual(linked, names)

    def test_every_notarized_release_updates_the_links(self):
        job = WORKFLOW.read_text().split("\n  links:\n")[1].split("\n  check:\n")[0]
        self.assertIn("needs: [release-macos, publish]", job)
        self.assertIn("if: needs.release-macos.outputs.notarized == 'true'", job)
        self.assertIn("uses: ./.github/workflows/download-links.yml", job)
        self.assertNotIn("secrets", job)


@unittest.skipUnless(platform.system() == "Darwin", "real ad-hoc signing is macOS-only")
class MacSigningSmokeTests(unittest.TestCase):
    def test_real_adhoc_signature_and_tamper_detection(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / "Fixture.app"
            executable = app / "Contents/MacOS/Fixture"
            executable.parent.mkdir(parents=True)
            # Copy bytes, not the system binary's SIP-protected filesystem flags.
            shutil.copyfile("/usr/bin/true", executable)
            executable.chmod(0o700)
            (app / "Contents/Info.plist").write_bytes(plistlib.dumps({
                "CFBundleIdentifier": "org.example.galeon-signing-fixture",
                "CFBundleExecutable": "Fixture",
                "CFBundlePackageType": "APPL",
                "CFBundleVersion": "1",
            }))
            signed = subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", str(app)], capture_output=True, text=True, timeout=30)
            self.assertEqual(signed.returncode, 0, signed.stderr)
            command = ["bash", str(ROOT / "scripts/verify-macos-release.sh"), str(app), "adhoc", "false"]
            verified = subprocess.run(command, capture_output=True, text=True, timeout=30)
            self.assertEqual(verified.returncode, 0, verified.stderr)
            self.assertEqual(verified.stdout, "signing=adhoc\nnotarized=false\n")
            # A changed executable must fail the same publication gate.
            with executable.open("ab") as binary:
                binary.write(b"tampered")
            rejected = subprocess.run(command, capture_output=True, text=True, timeout=30)
            self.assertNotEqual(rejected.returncode, 0)


if __name__ == "__main__":
    unittest.main()
