#!/usr/bin/env python3
"""Publish polish evidence (screenshots, videos) for a PR and print Markdown that shows it.

Cloud sessions can't attach files to GitHub comments (that upload is browser-only), so the
evidence goes on the orphan branch `polish-evidence`, one folder per PR and run:

    polish-evidence:pr-<PR>/<UTC stamp>/<file>

The repo is public, so raw.githubusercontent.com serves the images and they render inline in
a PR comment. A video (.webm/.mp4) also gets a small GIF preview when ffmpeg is installed, so
the interaction plays inline too; the full video is linked.

    python3 tools/polish_evidence.py <PR> <file> [<file> ...] [--comment "intro text"]

Prints the Markdown. With --comment it also posts it on the PR via board.py.
Nothing in your checkout changes: the files are committed with git plumbing and a
temporary index. Stdlib and git only.
"""
import argparse
import datetime
import os
import shutil
import subprocess
import sys
import tempfile
import time

BRANCH = "polish-evidence"
MAX_BYTES = 20 * 1024 * 1024
IMAGES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}
VIDEOS = {".webm", ".mp4", ".mov"}


def git(*args, env=None, inp=None) -> str:
    r = subprocess.run(["git", *args], capture_output=True, text=True, env=env, input=inp)
    if r.returncode:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r.stdout.strip()


def repo_slug() -> str:
    if os.environ.get("INSPA_REPO"):
        return os.environ["INSPA_REPO"]
    url = git("config", "--get", "remote.origin.url")
    tail = url.split("github.com", 1)[-1].lstrip(":/")
    return tail[:-4] if tail.endswith(".git") else tail


def gif_preview(video: str, out_dir: str) -> str | None:
    if not shutil.which("ffmpeg"):
        return None
    out = os.path.join(out_dir, os.path.splitext(os.path.basename(video))[0] + ".preview.gif")
    vf = "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse"
    r = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-t", "20", "-i", video, "-vf", vf, out], capture_output=True)
    return out if r.returncode == 0 and os.path.exists(out) and os.path.getsize(out) <= MAX_BYTES else None


def publish(pr: int, files: list[str]) -> list[tuple[str, str]]:
    """Commits the files under pr-<pr>/<stamp>/ on the evidence branch; returns (name, path) pairs."""
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    folder = f"pr-{pr}/{stamp}"
    entries = []
    for f in files:
        blob = git("hash-object", "-w", f)
        entries.append((os.path.basename(f), f"{folder}/{os.path.basename(f)}", blob))
    for attempt in range(5):
        parent = None
        if subprocess.run(["git", "fetch", "-q", "origin", f"+refs/heads/{BRANCH}:refs/remotes/origin/{BRANCH}"], capture_output=True).returncode == 0:
            parent = git("rev-parse", f"refs/remotes/origin/{BRANCH}")
        with tempfile.TemporaryDirectory() as tmp:
            env = {**os.environ, "GIT_INDEX_FILE": os.path.join(tmp, "index")}
            if parent:
                git("read-tree", parent, env=env)
            for _, path, blob in entries:
                git("update-index", "--add", "--cacheinfo", f"100644,{blob},{path}", env=env)
            tree = git("write-tree", env=env)
        msg = f"Polish evidence for PR #{pr} ({stamp})"
        commit = git("commit-tree", tree, *(["-p", parent] if parent else []), "-m", msg)
        if subprocess.run(["git", "push", "-q", "origin", f"{commit}:refs/heads/{BRANCH}"], capture_output=True).returncode == 0:
            return [(name, path) for name, path, _ in entries]
        time.sleep(2 ** attempt)
    raise RuntimeError("could not push to the polish-evidence branch after 5 tries")


def markdown(slug: str, published: list[tuple[str, str]], intro: str | None) -> str:
    raw = f"https://raw.githubusercontent.com/{slug}/{BRANCH}"
    blob = f"https://github.com/{slug}/blob/{BRANCH}"
    lines = [intro, ""] if intro else []
    previews = {n.replace(".preview.gif", ""): p for n, p in published if n.endswith(".preview.gif")}
    for name, path in published:
        ext = os.path.splitext(name)[1].lower()
        if name.endswith(".preview.gif"):
            continue
        if ext in VIDEOS:
            stem = os.path.splitext(name)[0]
            if stem in previews:
                lines.append(f"![{name} (preview)]({raw}/{previews[stem]})")
            lines.append(f"Video: [{name}]({blob}/{path}?raw=true)")
        elif ext in IMAGES:
            lines.append(f"**{name}**\n\n![{name}]({raw}/{path})")
        else:
            lines.append(f"File: [{name}]({blob}/{path})")
        lines.append("")
    lines.append(f"<sub>Evidence on the `{BRANCH}` branch, committed by `tools/polish_evidence.py`.</sub>")
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pr", type=int)
    ap.add_argument("files", nargs="+")
    ap.add_argument("--comment", metavar="INTRO", help="also post the Markdown on the PR, after this intro line")
    a = ap.parse_args()
    files = []
    with tempfile.TemporaryDirectory() as tmp:
        for f in a.files:
            if not os.path.isfile(f):
                sys.exit(f"polish_evidence: no such file: {f}")
            if os.path.getsize(f) > MAX_BYTES:
                sys.exit(f"polish_evidence: {f} is over 20 MB; trim the video or lower the resolution")
            files.append(f)
            if os.path.splitext(f)[1].lower() in VIDEOS:
                g = gif_preview(f, tmp)
                if g:
                    files.append(g)
        published = publish(a.pr, files)
    md = markdown(repo_slug(), published, a.comment)
    print(md)
    if a.comment is not None:
        board = os.path.join(os.path.dirname(os.path.abspath(__file__)), "board.py")
        subprocess.run([sys.executable, board, "comment", str(a.pr), md], check=True)


if __name__ == "__main__":
    main()
