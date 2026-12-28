import os
import subprocess
import tempfile
import unittest
from unittest import mock

from folio_backend.agent import AgentSessions, SESSION_RE


class _Result:
    def __init__(self, stdout="", returncode=0):
        self.stdout = stdout
        self.returncode = returncode


class AgentSessionsTest(unittest.TestCase):
    def setUp(self):
        self.spool = tempfile.mkdtemp()
        self.calls = []
        self._orig = subprocess.run

    def tearDown(self):
        subprocess.run = self._orig

    def _fake_run(self, result=None):
        def run(cmd, **kwargs):
            self.calls.append(list(cmd))
            return result or _Result()
        return run

    def _mgr(self):
        return AgentSessions(
            agents=("claude", "codex"), spool_dir=self.spool,
            tmux_bin="tmux", socket="folio-agent",
            config="/nix/store/x.conf", session_command="folio-agent-session",
        )

    def test_spawn_creates_dir_and_new_session(self):
        subprocess.run = self._fake_run()
        mgr = self._mgr()
        name = mgr.spawn("claude")
        self.assertTrue(SESSION_RE.fullmatch(name))
        sid = SESSION_RE.fullmatch(name).group("id")
        self.assertTrue(os.path.isdir(os.path.join(self.spool, f"folio-agent-{sid}")))
        cmd = self.calls[-1]
        self.assertEqual(cmd[:3], ["tmux", "-L", "folio-agent"])
        self.assertEqual(cmd[3:5], ["-f", "/nix/store/x.conf"])
        self.assertIn("new-session", cmd)
        self.assertEqual(cmd[-2:], [os.path.join(self.spool, f"folio-agent-{sid}"), "claude"])

    def test_spawn_rejects_unconfigured_agent(self):
        subprocess.run = self._fake_run()
        with self.assertRaises(ValueError):
            self._mgr().spawn("gemini")

    def test_list_filters_and_parses(self):
        out = (
            "folio-agent--claude--0123abcd\t111\t1\tGrace\n"
            "folio-agent--codex--0123abcd\t100\t0\t\n"
            "folio-agent--gemini--0123abcd\t222\t0\t\n"   # not configured -> dropped
            "some-other-session\t333\t0\t\n"               # not ours -> dropped
        )
        subprocess.run = self._fake_run(_Result(stdout=out))
        rows = self._mgr().list()
        self.assertEqual([r["name"] for r in rows],
                         ["folio-agent--claude--0123abcd", "folio-agent--codex--0123abcd"])
        self.assertEqual([r["title"] for r in rows], ["Grace", ""])
        self.assertEqual(rows[0]["agent"], "claude")

    def test_spawn_with_prompt_and_title(self):
        subprocess.run = self._fake_run()
        name = self._mgr().spawn("claude", title=" On\tgrace; ", prompt="About this;")
        spawn, rename = self.calls
        self.assertEqual(spawn[spawn.index("-e") + 1], "AGENT_START_PROMPT=About this\\;")
        self.assertEqual(rename, ["tmux", "-L", "folio-agent", "set-option", "-t", name,
                                  "@title", "On grace\\;"])

    def test_spawn_rejects_oversized_prompt(self):
        subprocess.run = self._fake_run()
        with self.assertRaises(ValueError):
            self._mgr().spawn("claude", prompt="x" * 9000)
        self.assertEqual(self.calls, [])

    def test_rename_sets_and_clears(self):
        subprocess.run = self._fake_run()
        mgr = self._mgr()
        name = "folio-agent--claude--0123abcd"
        self.assertEqual(mgr.rename(name, "x" * 200), "x" * 80)
        self.assertEqual(mgr.rename(name, "  "), "")
        self.assertEqual(self.calls[-1][-2:], ["-u", "@title"])
        with self.assertRaises(ValueError):
            mgr.rename("folio-agent--gemini--0123abcd", "x")

    def test_kill_removes_only_matching_dir(self):
        subprocess.run = self._fake_run()
        mgr = self._mgr()
        name = mgr.spawn("codex")
        sid = SESSION_RE.fullmatch(name).group("id")
        workdir = os.path.join(self.spool, f"folio-agent-{sid}")
        self.assertTrue(os.path.isdir(workdir))
        mgr.kill(name)
        self.assertFalse(os.path.exists(workdir))
        self.assertIn(["tmux", "-L", "folio-agent", "kill-session", "-t", name],
                      self.calls)

    def test_kill_forgets_restore_record(self):
        subprocess.run = self._fake_run()
        mgr = self._mgr()
        name = mgr.spawn("codex")
        with tempfile.TemporaryDirectory() as home, \
                mock.patch.dict(os.environ, {"HOME": home}):
            record = os.path.join(home, ".local", "state", "agent-sessions",
                                  "folio-agent", name + ".json")
            os.makedirs(os.path.dirname(record))
            with open(record, "w") as handle:
                handle.write("{}")
            mgr.kill(name)
            self.assertFalse(os.path.exists(record))
            mgr.kill(name)  # no record left: still fine

    def test_kill_failure_keeps_restore_record_and_workdir(self):
        mgr = self._mgr()
        name = "folio-agent--claude--0123abcd"
        workdir = mgr._workdir("0123abcd")
        os.makedirs(workdir)
        with tempfile.TemporaryDirectory() as home, \
                mock.patch.dict(os.environ, {"HOME": home}):
            record = os.path.join(home, ".local", "state", "agent-sessions",
                                  "folio-agent", name + ".json")
            os.makedirs(os.path.dirname(record))
            with open(record, "w") as handle:
                handle.write("{}")
            with mock.patch("subprocess.run", side_effect=subprocess.CalledProcessError(1, "tmux")):
                with self.assertRaises(subprocess.CalledProcessError):
                    mgr.kill(name)
            self.assertTrue(os.path.exists(record))
            self.assertTrue(os.path.isdir(workdir))

    def test_kill_rejects_bad_name(self):
        subprocess.run = self._fake_run()
        with self.assertRaises(ValueError):
            self._mgr().kill("../../etc/passwd")

    def test_kill_rejects_wrong_agent_even_if_wellformed(self):
        subprocess.run = self._fake_run()
        mgr = self._mgr()
        name = mgr.spawn("claude")
        sid = SESSION_RE.fullmatch(name).group("id")
        workdir = os.path.join(self.spool, f"folio-agent-{sid}")
        with self.assertRaises(ValueError):
            mgr.kill(f"folio-agent--gemini--{sid}")
        self.assertTrue(os.path.isdir(workdir))  # real session's dir untouched

    def test_spawn_without_config_omits_f_flag(self):
        subprocess.run = self._fake_run()
        mgr = AgentSessions(
            agents=("claude",), spool_dir=self.spool, tmux_bin="tmux",
            socket="folio-agent", config=None, session_command="folio-agent-session",
        )
        mgr.spawn("claude")
        self.assertNotIn("-f", self.calls[-1])

    def test_send_pipes_text_to_send_command(self):
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append((list(cmd), kwargs))

        subprocess.run = fake_run
        mgr = AgentSessions(
            agents=("claude", "codex"), spool_dir=self.spool, tmux_bin="tmux",
            socket="folio-agent", config=None,
            session_command="folio-agent-session", send_command="/x/agent-send",
        )
        name = "folio-agent--claude--0123abcd"
        mgr.send(name, "hi")
        self.assertEqual(calls[-1], (
            ["/x/agent-send", "-L", "folio-agent", name],
            {"input": "hi", "encoding": "utf-8", "check": True, "timeout": 10},
        ))

    def test_send_command_defaults_to_agent_send(self):
        self.assertEqual(
            AgentSessions(agents=("claude",), spool_dir=self.spool).send_command,
            "agent-send",
        )

    def test_send_rejects_bad_name_before_running(self):
        subprocess.run = self._fake_run()
        mgr = self._mgr()
        with self.assertRaises(ValueError):
            mgr.send("../../etc/passwd", "hi")
        with self.assertRaises(ValueError):
            mgr.send("folio-agent--gemini--0123abcd", "hi")
        self.assertEqual(self.calls, [])

    def test_list_returns_empty_on_nonzero_returncode(self):
        subprocess.run = self._fake_run(_Result(stdout="", returncode=1))
        self.assertEqual(self._mgr().list(), [])


if __name__ == "__main__":
    unittest.main()
