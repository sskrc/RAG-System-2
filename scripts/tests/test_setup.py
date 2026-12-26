"""セットアップ (async-setup.sh と setup/) の試験: 段と並列のジョブの失敗の扱い・ファイルの置き方・
秘密の優先・LXD のコンテナの止め方と公開の口・前段のプロキシ。LXD は偽の `lxc` に答えさせる。"""
import json
import os
import shutil
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

FAKE_LXC = r"""#!/usr/bin/env bash
# LXD のコンテナ 1 つを $LXC_STATE のファイルで持つ。呼び出しは calls に残す。
set -u
printf '%s\n' "$*" >>"$LXC_STATE/calls"
c="$LXC_STATE/c"
case "$1 ${2:-}" in
  "info "*) [[ -d "$c" ]] || exit 1; printf 'Name: x\nStatus: %s\n' "$(cat "$c/status")" ;;
  "init "*)
    mkdir -p "$c/config" "$c/devices"; echo STOPPED >"$c/status"; shift 3
    while (($#)); do [[ "$1" == -c ]] && { printf '%s' "${2#*=}" >"$c/config/${2%%=*}"; shift; }; shift; done ;;
  "start "*)
    [[ -z "${LXC_START_ERROR:-}" ]] || { echo "Error: $LXC_START_ERROR" >&2; exit 7; }
    if [[ -n "${LXC_GPU_FAILS:-}" && -d "$c/devices/gpu" ]]; then echo 'Error: Failed to start device "gpu"' >&2; exit 5; fi
    echo RUNNING >"$c/status" ;;
  "stop "*) if [[ -n "${LXC_STOP_HANGS:-}" && "$2" != --force ]]; then exit 1; fi; echo STOPPED >"$c/status" ;;
  "config get") cat "$c/config/$4" 2>/dev/null || true ;;
  "config set") shift 3; for kv in "$@"; do printf '%s' "${kv#*=}" >"$c/config/${kv%%=*}"; done ;;
  "config device")
    case "$3" in
      list) ls "$c/devices" ;;
      get) [[ -d "$c/devices/$5" ]] || { echo "Error: no device" >&2; exit 1; }; cat "$c/devices/$5/$6" 2>/dev/null || true ;;
      remove) [[ -d "$c/devices/$5" ]] || exit 1; rm -r "$c/devices/$5" ;;
      add)
        [[ ! -d "$c/devices/$5" ]] || exit 1
        mkdir "$c/devices/$5"; printf '%s' "$6" >"$c/devices/$5/type"; d="$c/devices/$5"; shift 6
        for kv in "$@"; do printf '%s' "${kv#*=}" >"$d/${kv%%=*}"; done ;;
    esac ;;
  "exec "*)
    case "$*" in
      *VERSION_ID*) echo 26.04 ;;
      *PG_VERSION*) if [[ -n "${LXC_HAS_DB:-}" ]]; then echo yes; else echo no; fi ;;
      *setup-secrets.env*) cat "$LXC_STATE/copy" 2>/dev/null || exit 1 ;;
      *Caddyfile*) [[ -n "${LXC_CADDY_READY:-}" ]] ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
"""


class SetupTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="rag-setup-test-"))
        self.addCleanup(shutil.rmtree, self.dir)
        self.state = self.dir / "lxc"
        self.state.mkdir()
        (self.dir / "bin").mkdir()
        lxc = self.dir / "bin/lxc"
        lxc.write_text(FAKE_LXC)
        lxc.chmod(0o755)

    def bash(self, script, **env):
        """<script> をまっさらな環境の bash で流す。"""
        base = {"HOME": str(self.dir), "PATH": f"{self.dir}/bin:{os.environ['PATH']}", "LXC_STATE": str(self.state), "TMPDIR": str(self.dir)}
        return subprocess.run(
            ["bash", "-c", textwrap.dedent(script)], cwd=self.dir, env=base | env,
            text=True, capture_output=True, timeout=120,
        )

    def host(self, script, **env):
        """ホストの側の関数を読み込んでから <script>。"""
        return self.bash(f'source "{ROOT}/async-setup.sh"\nLXD_CONTAINER_NAME=box\n' + textwrap.dedent(script), **env)

    def container(self, script, **env):
        """コンテナのインストーラの関数を、main を呼ばずに読み込んでから <script>。"""
        installer = self.dir / "installer.sh"
        if not installer.exists():
            text = subprocess.run([ROOT / "setup/bundle-container.sh"], check=True, capture_output=True, text=True).stdout
            self.assertTrue(text.endswith('\nmain "$@"\n'))
            installer.write_text(text.removesuffix('main "$@"\n'))
        return self.bash(
            f'set -- --phase render --root "{self.dir}/out"\nsource "{installer}"\n' + textwrap.dedent(script),
            RAG_SETTINGS_ENV="/dev/null", RAG_TREE=str(ROOT), **env,
        )

    def calls(self):
        path = self.state / "calls"
        return path.read_text().splitlines() if path.exists() else []


class Steps(SetupTest):
    def test_a_step_that_fails_half_way_ends_the_setup(self):
        run = self.host("""
            step() { echo before; false; echo after; }
            run_timed_step "A step" step
            echo "the next step"
        """)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("before", run.stdout)
        self.assertNotIn("after\n", run.stdout)
        self.assertNotIn("the next step", run.stdout)
        self.assertRegex(run.stdout + run.stderr, r"A step failed after .*\(rc=1\)")

    def test_what_a_step_sets_stays_set_and_its_time_is_logged(self):
        run = self.host("""
            step() { VALUE="$1"; }
            run_timed_step "A step" step 42
            echo "VALUE=$VALUE"
        """)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("VALUE=42", run.stdout)
        self.assertRegex(run.stdout + run.stderr, r"A step completed in ")

    def test_a_step_called_where_errexit_is_ignored_is_refused(self):
        for call in ('run_timed_step S step || true', 'if run_timed_step S step; then :; fi', '! run_timed_step S step'):
            run = self.host(f"step() {{ echo ran; }}\n{call}\necho went on\n")
            self.assertNotEqual(run.returncode, 0, call)
            self.assertNotIn("ran\n", run.stdout, call)

    def test_no_step_of_the_setup_is_called_that_way(self):
        for path in [ROOT / "async-setup.sh", *(ROOT / "setup").rglob("*.sh")]:
            for line in path.read_text().splitlines():
                code = line.strip()
                if "run_timed_step " not in code or code.startswith(("#", "die ")):
                    continue
                self.assertRegex(code, r'^\(?run_timed_step ("|\\")', f"{path}: {line}")
                self.assertNotRegex(code, r"\|\||&&", f"{path}: {line}")

    def test_a_job_that_fails_half_way_fails_and_stops_the_others(self):
        run = self.host("""
            bad() { sleep 0.3; false; echo went on; }
            slow() { sleep 60; echo slow ended; }
            phase() {
              async_prepare_logs
              run_async_job slow slow
              run_async_job bad bad
              wait_async_jobs
            }
            SECONDS=0
            trap 'echo "seconds=$SECONDS"' EXIT
            phase
            echo "after the phase"
        """)
        self.assertNotEqual(run.returncode, 0)
        output = run.stdout + run.stderr
        self.assertNotIn("after the phase", output)
        self.assertNotIn("went on", output)
        self.assertRegex(output, r"bad job failed .*exit code 1")
        self.assertLess(int(output.split("seconds=")[1].split()[0]), 30)


class ContainerFiles(SetupTest):
    def test_a_file_that_cannot_be_written_whole_stops_the_setup_and_keeps_the_old_one(self):
        run = self.container("""
            printf 'the old one\\n' | emit_file /etc/x.conf 0600
            (trap '' XFSZ; ulimit -f 1; head -c 100000 /dev/zero | emit_file /etc/x.conf 0600)
            echo went on
        """)
        self.assertNotEqual(run.returncode, 0)
        self.assertNotIn("went on", run.stdout)
        self.assertEqual((self.dir / "out/etc/x.conf").read_text(), "the old one\n")
        self.assertEqual([p.name for p in (self.dir / "out/etc").iterdir()], ["x.conf"])

    def test_the_old_tree_comes_back_when_the_new_one_cannot_be_put_there(self):
        for name in ("tree", "new"):
            (self.dir / name).mkdir()
            (self.dir / name / "which").write_text(name)
        swap = 'swap_tree "$HOME/new" "$HOME/tree" "$HOME/previous"'
        run = self.container('mv() { [[ "$1" == */new ]] && return 1; command mv "$@"; }\n' + swap)
        self.assertNotEqual(run.returncode, 0)
        self.assertEqual((self.dir / "tree/which").read_text(), "tree")
        self.assertFalse((self.dir / "previous").exists())
        run = self.container(swap)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual((self.dir / "tree/which").read_text(), "new")
        self.assertFalse((self.dir / "previous").exists())

    def test_an_archive_that_never_comes_is_not_waited_for_for_ever(self):
        run = self.container('REPO_ARCHIVE_WAIT_SECONDS=1\nwait_for_repo_archive "$HOME/none.tar.gz"\necho went on')
        self.assertNotEqual(run.returncode, 0)
        self.assertNotIn("went on", run.stdout)

    def test_every_unit_is_tried_and_the_ones_that_do_not_start_are_named(self):
        run = self.container("""
            start_sandbox_broker() { :; }
            systemctl() { echo "systemctl $*"; [[ "$*" != "restart rag-backend" ]]; }
            start_app_units
            echo went on
        """)
        self.assertNotEqual(run.returncode, 0)
        self.assertNotIn("went on", run.stdout)
        self.assertIn("systemctl restart rag-index-worker", run.stdout)
        self.assertIn("rag-backend", run.stderr + run.stdout.split("systemctl restart rag-index-worker")[1])

    def test_smbd_does_not_start_without_the_limit_on_wrong_passwords(self):
        script = """
            systemctl() { echo "systemctl $*"; }
            pdbedit() {
              if [[ "$*" == *" -C "* ]]; then return 0; fi
              case "$2" in "bad lockout attempt") v=%s ;; *) v=30 ;; esac
              printf 'account policy "%%s" description: x\\naccount policy "%%s" value is: %%s\\n' "$2" "$2" "$v"
            }
            restart_samba
        """
        run = self.container(script % 0)
        self.assertNotEqual(run.returncode, 0)
        self.assertNotIn("restart smbd", run.stdout)
        run = self.container(script % 10)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("systemctl restart smbd", run.stdout)

    def test_the_guard_is_reloaded_and_never_restarted_with_the_units(self):
        text = (ROOT / "setup/container/99-main.sh").read_text()
        apply = text.split("\napply_config() {\n")[1].split("\n}\n")[0]
        self.assertIn("start_loopback_guard", apply)
        self.assertIn('"unit rag-loopback-guard") ;;', apply)


class FrontendInputs(SetupTest):
    def test_the_hash_follows_every_input_and_a_missing_one_is_a_failure(self):
        inputs = self.container('printf "%s\\n" "${FRONTEND_BUILD_INPUTS[@]}"').stdout.split()
        for needed in ("deploy/content-security-policies.env", "deploy/proxy-routes.json", "apps/frontend-web/vite.proxy.ts", "apps/frontend-web/vite.chunks.ts"):
            self.assertIn(needed, inputs)
        tree = self.dir / "tree"
        for name in inputs:
            self.assertTrue((ROOT / name).exists(), name)
            path = tree / name
            if (ROOT / name).is_dir():
                path = path / "file"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("1")
        (tree / "x.manifest.json").write_text("1")

        def digest():
            run = self.container(f'cd "{tree}"; hash="$(frontend_inputs_hash)" || die missing; echo "hash=$hash"')
            return run.returncode, run.stdout.strip().split("hash=")[-1]

        rc, first = digest()
        self.assertEqual(rc, 0)
        (tree / "deploy/content-security-policies.env").write_text("2")
        self.assertNotEqual(digest()[1], first)
        (tree / "deploy/proxy-routes.json").unlink()
        self.assertNotEqual(digest()[0], 0)

    def test_what_vite_reads_from_deploy_is_an_input(self):
        inputs = self.container('printf "%s\\n" "${FRONTEND_BUILD_INPUTS[@]}"').stdout.split()
        import re
        for config in ("vite.config.ts", "vite.proxy.ts", "vite.chunks.ts"):
            for name in re.findall(r"['\"/](deploy/[\w.-]+\.\w+)", (ROOT / "apps/frontend-web" / config).read_text()):
                self.assertIn(name, inputs, config)


class Secrets(SetupTest):
    TOML = '[deploy]\nPUBLIC_BIND_ADDRESS = "127.0.0.1"\n'

    def resolve(self, toml="", sidecar="", copy=None, show="QDRANT_API_KEY", command="setup", **env):
        (self.dir / "t.toml").write_text(self.TOML + toml)
        side = self.dir / "t.secrets.env"
        side.write_text(sidecar)
        (self.state / "c").mkdir(exist_ok=True)
        (self.state / "c/status").write_text("RUNNING")
        if copy is not None:
            (self.state / "copy").write_text(copy)
        run = self.host(f"""
            CONFIG_FILE="$HOME/t.toml"; COMMAND={command}
            load_config_file
            RAG_CONTAINER_DATA_DIR=/var/lib/rag-system
            resolve_setup_secrets
            printf 'value=%s\\n' "${{{show}}}"
        """, **env)
        value = run.stdout.split("value=")[-1].strip() if run.returncode == 0 else None
        return run, value, side.read_text()

    def test_the_order_is_toml_environment_sidecar_copy(self):
        side = "QDRANT_API_KEY=from-sidecar\n"
        copy = "QDRANT_API_KEY=ZnJvbS1jb3B5\n"
        toml = 'QDRANT_API_KEY = "from-toml"\n'
        self.assertEqual(self.resolve(toml, side, copy, QDRANT_API_KEY="from-env")[1], "from-toml")
        self.assertEqual(self.resolve("", side, copy, QDRANT_API_KEY="from-env")[1], "from-env")
        self.assertEqual(self.resolve("", side, copy)[1], "from-sidecar")
        self.assertEqual(self.resolve('QDRANT_API_KEY = ""\n', side, copy)[1], "from-sidecar")
        self.assertEqual(self.resolve("", "", copy)[1], "from-copy")

    def test_the_operators_value_replaces_the_one_on_record(self):
        run, value, side = self.resolve('QDRANT_API_KEY = "new"\n', "QDRANT_API_KEY=old\nOTHER=1\n")
        self.assertEqual(value, "new")
        self.assertIn("QDRANT_API_KEY=new", side)
        self.assertNotIn("old", side)
        self.assertIn("OTHER=1", side)
        self.assertIn("QDRANT_API_KEY", run.stdout + run.stderr)

    def test_a_generated_value_with_shell_characters_comes_back_as_it_was(self):
        self.assertEqual(self.resolve("", "QDRANT_API_KEY=a\\$b\\'c\\ d\n")[1], "a$b'c d")

    def test_the_databases_password_is_not_changed_under_the_database(self):
        toml, side = 'AUTHENTIK_PG_PASS = "new"\n', "AUTHENTIK_PG_PASS=old\n"
        run, _, after = self.resolve(toml, side, show="AUTHENTIK_PG_PASS", LXC_HAS_DB="1")
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("ALTER USER", run.stdout + run.stderr)
        self.assertEqual(after, side)
        # サイドカーが無くても、コンテナの写しが前の値を覚えている。
        run, _, _ = self.resolve(toml, "", "AUTHENTIK_PG_PASS=b2xk\n", show="AUTHENTIK_PG_PASS", LXC_HAS_DB="1")
        self.assertNotEqual(run.returncode, 0)
        # データベースがまだ無いときと、前と同じ値のときは進む。
        self.assertEqual(self.resolve(toml, side, "", show="AUTHENTIK_PG_PASS")[1], "new")
        same = "AUTHENTIK_PG_PASS=new\n"
        self.assertEqual(self.resolve(toml, same, "", show="AUTHENTIK_PG_PASS", LXC_HAS_DB="1")[1], "new")

    def test_what_authentik_holds_is_not_changed_by_apply_config(self):
        toml, side = 'OIDC_CLIENT_SECRET = "new"\n', "OIDC_CLIENT_SECRET=old\n"
        run, _, after = self.resolve(toml, side, show="OIDC_CLIENT_SECRET", command="apply-config")
        self.assertNotEqual(run.returncode, 0)
        self.assertEqual(after, side)
        self.assertEqual(self.resolve(toml, side, show="OIDC_CLIENT_SECRET")[1], "new")

    def test_the_env_table_takes_no_name_of_the_settings(self):
        run, _, _ = self.resolve('[env]\nQDRANT_API_KEY = "x"\n')
        self.assertNotEqual(run.returncode, 0)


class Lxd(SetupTest):
    def launch(self, gpus="", **env):
        run = self.host(f"""
            LXD_IMAGE=ubuntu:26.04; RECREATE_CONTAINER=false; ENABLE_GPU=x
            gpu_attach_plan_from_setting() {{ {"printf '%s\\n' " + gpus if gpus else ":"}; }}
            run_timed_step Launching launch_container
            echo went on
        """, **env)
        return run

    def made(self, gpus=""):
        run = self.launch(gpus)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        (self.state / "calls").unlink()

    def stops(self):
        return [c for c in self.calls() if c.startswith("stop")]

    def status(self):
        return (self.state / "c/status").read_text().strip()

    def test_a_new_container_starts_once_with_everything(self):
        run = self.launch("nvidia.com/gpu=all")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual((self.status(), self.stops()), ("RUNNING", []))
        self.assertEqual(sorted(os.listdir(self.state / "c/devices")), ["fuse", "gpu"])
        self.assertEqual((self.state / "c/config/security.nesting").read_text(), "true")

    def test_a_running_container_whose_gpus_are_the_same_is_not_stopped(self):
        for gpus in ("", "nvidia.com/gpu=all", "nvidia.com/gpu=0 nvidia.com/gpu=1"):
            shutil.rmtree(self.state / "c", ignore_errors=True)
            self.made(gpus)
            self.assertEqual(self.launch(gpus).returncode, 0)
            self.assertEqual([c for c in self.calls() if c.split()[0] in ("stop", "start")], [], gpus)
            self.assertFalse([c for c in self.calls() if " add " in c or " remove " in c], gpus)

    def test_a_change_stops_it_with_time_to_end_and_starts_it_again(self):
        self.made("nvidia.com/gpu=0 nvidia.com/gpu=1")
        self.assertEqual(self.launch("nvidia.com/gpu=0").returncode, 0)
        self.assertEqual(self.stops(), ["stop --timeout 120 box"])
        self.assertEqual(self.status(), "RUNNING")
        self.assertEqual(sorted(os.listdir(self.state / "c/devices")), ["fuse", "gpu"])

    def test_only_one_that_does_not_end_is_killed(self):
        self.made("nvidia.com/gpu=0")
        self.assertEqual(self.launch("", LXC_STOP_HANGS="1").returncode, 0)
        self.assertEqual(self.stops(), ["stop --timeout 120 box", "stop --force box"])

    def test_a_container_that_does_not_start_ends_the_setup(self):
        run = self.launch("", LXC_START_ERROR="no space left")
        self.assertNotEqual(run.returncode, 0)
        self.assertNotIn("went on", run.stdout)
        self.assertIn("no space left", run.stderr)
        self.assertIn("rc=7", run.stdout + run.stderr)

    def test_a_gpu_that_does_not_start_is_left_out(self):
        run = self.launch("nvidia.com/gpu=all", LXC_GPU_FAILS="1")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(self.status(), "RUNNING")
        self.assertEqual(os.listdir(self.state / "c/devices"), ["fuse"])

    def test_a_gpu_plan_that_fails_stops_nothing(self):
        self.made("nvidia.com/gpu=0")
        run = self.host("""
            LXD_IMAGE=ubuntu:26.04; RECREATE_CONTAINER=false; ENABLE_GPU=x
            gpu_attach_plan_from_setting() { return 1; }
            run_timed_step Launching launch_container
        """)
        self.assertNotEqual(run.returncode, 0)
        self.assertEqual((self.status(), self.stops()), ("RUNNING", []))

    def proxies(self, argument="", **env):
        return self.host(f"""
            PUBLIC_BIND_ADDRESS=192.0.2.1; APP_SERVICE_PORT=28080; AUTHENTIK_SERVICE_PORT=29000; FS_SMB_ENABLED=true
            run_timed_step Proxies configure_lxd_proxies {argument}
        """, **env)

    def test_no_public_address_is_open_before_caddy_reads_who_asks(self):
        self.made()
        self.assertEqual(self.proxies().returncode, 0)
        self.assertEqual(os.listdir(self.state / "c/devices"), ["fuse"])
        self.assertNotEqual(self.proxies("installed").returncode, 0)
        self.assertEqual(os.listdir(self.state / "c/devices"), ["fuse"])
        self.assertEqual(self.proxies("installed", LXC_CADDY_READY="1").returncode, 0)
        devices = self.state / "c/devices"
        self.assertEqual(sorted(os.listdir(devices)), ["fuse", "rag_app", "rag_auth", "rag_smb"])
        for name, protocol in (("rag_app", "true"), ("rag_auth", "true"), ("rag_smb", "false")):
            self.assertEqual((devices / name / "proxy_protocol").read_text(), protocol)
        constants = json.dumps(json.loads((ROOT / "setup/constants.json").read_text()))
        self.assertIn((devices / "rag_app/connect").read_text().rsplit(":", 1)[1], constants)


class FrontProxy(SetupTest):
    def render(self, line=""):
        (self.dir / "t.toml").write_text(f'[deploy]\nPUBLIC_BIND_ADDRESS = "127.0.0.1"\n{line}\n')
        shutil.rmtree(self.dir / "r", ignore_errors=True)
        run = self.bash(f'"{ROOT}/async-setup.sh" render "$HOME/r" "$HOME/t.toml"')
        caddyfile = self.dir / "r/etc/caddy/Caddyfile"
        return run, caddyfile.read_text() if run.returncode == 0 else ""

    def test_nobodys_header_is_taken_unless_a_proxy_is_named(self):
        run, text = self.render()
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertNotIn("trusted_proxies", text)

    def test_the_named_ones_are_trusted_only_on_the_ports_that_know_the_peer(self):
        run, text = self.render('FRONT_PROXY_ADDRESSES = "192.0.2.10,  2001:DB8:0::1,192.0.2.10"')
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(text.count("        trusted_proxies static 192.0.2.10 2001:db8::1\n        trusted_proxies_strict\n"), 2)
        self.assertEqual(text.count("    servers :"), 2)

    def test_the_backend_and_authentik_get_the_one_address_caddy_decided(self):
        _, text = self.render()
        sites = text.split("\nhttp://:")
        self.assertIn("header_up X-Forwarded-For {client_ip}", sites[1])
        self.assertIn("header_up X-Forwarded-For {client_ip}", sites[2])
        for block in sites[1].split("header_up X-Rag-Proxy")[1:]:
            self.assertEqual(block.splitlines()[1].strip(), "header_up X-Forwarded-For {client_ip}")

    def test_the_first_setup_is_not_reached_through_a_proxy(self):
        _, text = self.render()
        block = text.split("handle /api/setup* {")[1].split("reverse_proxy")[0]
        self.assertIn("@setup_forwarded header X-Forwarded-For *", block)
        self.assertIn("respond @setup_forwarded", block)

    def test_a_range_or_a_name_is_refused(self):
        for value in ("192.0.2.0/24", "proxy.example.com", "0.0.0.0/0", "192.0.2.10 }"):
            run, _ = self.render(f'FRONT_PROXY_ADDRESSES = "{value}"')
            self.assertNotEqual(run.returncode, 0, value)
            self.assertIn("FRONT_PROXY_ADDRESSES", run.stdout + run.stderr)


class Units(SetupTest):
    def test_the_backend_does_not_start_without_the_guard(self):
        text = (ROOT / "setup/container/95-units.sh").read_text()
        unit = text.split("emit_file /etc/systemd/system/rag-backend.service")[1].split("[Service]")[0]
        self.assertIn("\nRequires=rag-loopback-guard.service\n", unit)
        self.assertRegex(unit, r"\nAfter=.*\brag-loopback-guard\.service")


if __name__ == "__main__":
    unittest.main()
