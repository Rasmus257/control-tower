# Security

Found a way to make Tower run, read or send something it should not, or act without your yes? Please [report it privately](https://github.com/Rasmus257/control-tower/security/advisories/new), not in a public issue.

Say what you did, what happened, and if it was on Windows, Mac or Linux. Leave your own keys out of it.

Fixes only go into the newest version, see [how to get it](README.md#install).

## GPT build rights

**Tower's rights** are the default. Builds can use the web and write in the project, worktree, report and temporary folders. With permission profiles, Tower closes common keys, sign-ins, chat logs and its own settings and keeps stricter personal Codex rules. Project settings cannot grant wider rights.

The simple Windows sandbox is an exception. It cannot close individual files. Tower uses its usual workspace writes, internet and Codex's automatic reviewer there and names the personal rules it skips. Other sandboxes require permission profiles to use Tower's rights.

**My own Codex setup** uses your personal Codex permissions. A job reads the web unattended and may be able to read keys and chats. Tower keeps common GitHub sign-in files, its service key and the choice itself closed where Codex supports that. With **full access**, the job can read those too, change this setting and push without review. The simple Windows sandbox and older Codex versions without permission profiles cannot close individual files either.

Your choice applies when a build starts or resumes. It leaves Tower's read-only reviews, sandboxed Git commands, fetches and pushes unchanged.

What a job can still get at is in the [README](README.md), under "What it reads, and what leaves your computer". Know a way to close one of those? Tell me that too.
