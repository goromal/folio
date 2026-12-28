"""Ephemeral temp-dir agent sessions for the Folio companion.

Each session is a tmux session on a dedicated socket, running the chosen agent
CLI in a throwaway directory keyed by the session id. Mirrors agent_ui's tmux
management but with no devshell/workspace binding.
"""
import os
import re
import secrets
import shutil
import subprocess

SAFE_AGENT = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_-]*$")
SESSION_RE = re.compile(
    r"^folio-agent--(?P<agent>[A-Za-z0-9_][A-Za-z0-9_-]*)--(?P<id>[0-9a-f]{8})$"
)

TITLE_MAX = 80
# Opening message for a new session. tmux caps a whole command at 16 KiB.
MAX_PROMPT_BYTES = 8 * 1024


def clean_title(title):
    """Collapse whitespace (tabs/newlines would break list parsing) and drop control chars."""
    title = "".join(ch for ch in str(title) if ch.isprintable() or ch.isspace())
    return " ".join(title.split())[:TITLE_MAX]


def tmux_arg(text):
    """tmux reads a trailing ";" on any argument as a command separator."""
    return text[:-1] + "\\;" if text.endswith(";") else text


def forget_restore_record(socket, name):
    """Drop the record anixpkgs' agent-session-run keeps so a reboot can bring
    the session back (~/.local/state/agent-sessions/<socket>/<name>.json): a
    session the user killed must stay dead."""
    path = os.path.join(
        os.path.expanduser("~"), ".local", "state", "agent-sessions", socket, f"{name}.json"
    )
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


class AgentSessions:
    def __init__(
        self, agents, spool_dir, tmux_bin="tmux", socket="folio-agent",
        config=None, session_command="folio-agent-session",
        send_command="agent-send",
    ):
        self.agents = tuple(a for a in agents if SAFE_AGENT.fullmatch(a))
        self.spool_dir = os.path.abspath(spool_dir)
        self.tmux_bin = tmux_bin
        self.socket = socket
        self.config = config
        self.session_command = session_command
        self.send_command = send_command

    def _base(self):
        return [self.tmux_bin, "-L", self.socket]

    def _workdir(self, session_id):
        return os.path.join(self.spool_dir, f"folio-agent-{session_id}")

    def list(self):
        try:
            result = subprocess.run(
                self._base() + [
                    "list-sessions", "-F",
                    "#{session_name}\t#{session_created}\t#{session_attached}\t#{@title}",
                ],
                check=False, capture_output=True, text=True, timeout=10,
            )
        except (OSError, subprocess.SubprocessError):
            return []
        if result.returncode != 0:
            return []
        rows = []
        for line in result.stdout.splitlines():
            try:
                name, created, attached, title = line.split("\t")
                created_i = int(created)
                attached_i = int(attached)
            except ValueError:
                continue
            match = SESSION_RE.fullmatch(name)
            if not match or match.group("agent") not in self.agents:
                continue
            rows.append({
                "name": name, "agent": match.group("agent"),
                "created": created_i, "attached": attached_i, "title": title,
            })
        return sorted(rows, key=lambda r: r["created"], reverse=True)

    def spawn(self, agent, title="", prompt=""):
        """Start a session, optionally labelled and opened with a first message
        (anixpkgs' agent-session-run hands AGENT_START_PROMPT to the agent)."""
        if agent not in self.agents:
            raise ValueError("unconfigured agent")
        if len(prompt.encode("utf-8", "surrogatepass")) > MAX_PROMPT_BYTES or "\0" in prompt:
            raise ValueError("invalid prompt")
        session_id = secrets.token_hex(4)
        name = f"folio-agent--{agent}--{session_id}"
        workdir = self._workdir(session_id)
        os.makedirs(workdir, mode=0o700, exist_ok=True)
        command = self._base()
        if self.config:
            command += ["-f", self.config]
        command += ["new-session", "-d", "-s", name]
        if prompt.strip():
            command += ["-e", tmux_arg("AGENT_START_PROMPT=" + prompt)]
        command += [self.session_command, workdir, agent]
        try:
            subprocess.run(command, check=True, timeout=10)
        except Exception:
            shutil.rmtree(workdir, ignore_errors=True)
            raise
        if clean_title(title):
            try:
                self.rename(name, title)
            except (OSError, subprocess.SubprocessError):
                pass  # the session is running; a missing label is only cosmetic
        return name

    def rename(self, name, title):
        """Store a display title as a tmux user option, so it lives exactly as long as
        the session. An empty title clears it (the UI falls back to agent + id)."""
        match = SESSION_RE.fullmatch(name)
        if not match or match.group("agent") not in self.agents:
            raise ValueError("invalid session name")
        title = clean_title(title)
        command = self._base() + ["set-option", "-t", name]
        command += ["@title", tmux_arg(title)] if title else ["-u", "@title"]
        subprocess.run(command, check=True, timeout=10)
        return title

    def send(self, name, text):
        """Type text into the session as one bracketed paste, then Enter (via
        anixpkgs' agent-send, shared with Agent UI)."""
        match = SESSION_RE.fullmatch(name)
        if not match or match.group("agent") not in self.agents:
            raise ValueError("invalid session name")
        subprocess.run(
            [self.send_command, "-L", self.socket, name],
            input=text, encoding="utf-8", check=True, timeout=10,
        )

    def kill(self, name):
        match = SESSION_RE.fullmatch(name)
        if not match or match.group("agent") not in self.agents:
            raise ValueError("invalid session name")
        subprocess.run(
            self._base() + ["kill-session", "-t", name], check=True, timeout=10
        )
        forget_restore_record(self.socket, name)
        workdir = self._workdir(match.group("id"))
        if (
            os.path.commonpath([self.spool_dir, os.path.abspath(workdir)])
            == self.spool_dir
            and os.path.isdir(workdir)
        ):
            shutil.rmtree(workdir, ignore_errors=True)
