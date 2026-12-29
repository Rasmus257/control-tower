# Control Tower

**One Claude Code chat that runs all the others.** Say what you want, and it hands each job to its own worker, built by Claude or by GPT.

<img src="docs/panel.png" align="right" width="340" alt="The panel: what is left of both plans, what needs you, running jobs, open PRs, dates and finished work">

> **You:** remake the 404 page. also fix the login crash
>
> **Tower:** Started: 404 page, GPT builds, Claude checks.
> Started: login crash, Claude builds, GPT checks.

- **One chat, every project.** Stop hunting through tabs for the session that needs you.
- **Two AIs, two plans.** One builds, the other one reviews. Uses the Claude and ChatGPT plans you already pay for.
- **Made for Claude Code, nicer with Codex.** Codex is an extra that both sides share. Image generation, for example: Claude asks, GPT makes the picture, and Claude builds with it.
- **The right model for every job.** Picked for you, by how hard the job is. [See how](#the-right-model-for-every-job).
- **You stay in charge.** Workers are told never to merge or message anyone. Their questions come to you in one place.
- **Everything at a glance.** Jobs, PRs, dates and what is left of your plans, live beside the chat.

## Fast and light

- **About 1 second** for the whole overview of a project. Most of that is GitHub answering.
- **0 tokens** for the panel. It refreshes every 30 seconds without asking any model.
- **0 dependencies.** No server, no build step, no install script.
- **About 3,500 tokens** to start Tower in a chat, once.

## How it works

1. **You type** `/tower fix the login crash`.
2. **Tower writes the brief**, picks the model and starts a worker: a normal Claude Code session in the background.
3. **The worker builds** in its own git worktree, tests it, has the other AI review it, and opens a PR.
4. **Tower checks the result** and comes back with what is done and the one thing it needs from you.

You can open any worker and read along, with the Chat button in the panel.

<br clear="right">

## The right model for every job

You do not have to pick a model. Tower looks at how hard the job is and picks for you, so a new colour does not eat your plan and a nasty bug gets the brains it needs.

| The job | Claude | GPT |
|---|---|---|
| A text, a colour, a small fix | Sonnet | Sol |
| Most jobs | Opus | Astra |
| Strange bugs, expensive mistakes | Opus, thinking harder | Astra, thinking harder |
| **Security** | **Mythos**, or Opus if you do not have it | Astra, only to review |
| When you ask for the big one | Fable | Astra, thinking harder |

**A job that grows moves up.** The same worker gets a stronger model and keeps everything it knows.

## Install

You need [Claude Code](https://code.claude.com/docs) 2.1.358 or newer, [Node.js](https://nodejs.org) 22.6 or newer, and [`gh`](https://cli.github.com) for your PRs. [Codex](https://openai.com/codex) is a nice extra: without it Claude does everything, except make images.

In Claude Code, in a terminal:

```
/plugin install control-tower --marketplace Rasmus257/control-tower
```

Then type `/tower`.

> [!TIP]
> Workers use your own permission mode, and run best in auto. In the default mode they stop at every command that needs an OK.

> [!NOTE]
> Every worker is a full Claude session on your plan. Tower asks before it runs more than four at once.

## Use

| Type | To |
|---|---|
| `/tower` | see what is going on |
| `/tower remake the 404 page` | start a job, in loose words |
| "let GPT do it", "use the big model", "both, I want to pick" | decide more yourself |
| `/tower-panel` | open the panel again |

Open the chat **in a project** and it only handles that one. Open it **in the folder your projects are in** and it handles all of them.

The first job in a new folder may be told that the folder is not trusted. Start a Claude chat there once and accept.

## Make it yours

Your things are in `~/control-tower`, outside the plugin, so updates never touch them.

| File | What it is |
|---|---|
| `board.md` | Jobs, dates and what needs you. Tower's memory, and yours to edit. |
| `me.md` | Your own rules in plain words, like "Claude gets two of every three jobs". They win. |
| `models.json` | Your own choice of models. |
| `reports/` | What each worker wrote, with screenshots. Pictures of finished jobs go after a week. |

<details>
<summary><b>Change the models</b></summary>

<br>

| Size | Claude | GPT |
|---|---|---|
| `easy` | `sonnet`, medium | `gpt-6.2-sol`, medium |
| `normal` | `opus`, high | `gpt-6.3-astra`, high |
| `hard` | `opus`, xhigh | `gpt-6.3-astra`, xhigh |
| `security` | `claude-mythos-5-2,opus`, xhigh | `gpt-6.3-astra`, xhigh |
| `fable` | `fable`, high | `gpt-6.3-astra`, xhigh |

In `models.json`, name only what you want to change:

```json
{ "hard": { "claude": ["fable,opus", "high"] } }
```

The second word is how hard it thinks. For Claude you can name more models with commas: the next one takes over when you do not have the first, or it is busy.

Tower calls the GPT builder Astra, after its model.

</details>

<details>
<summary><b>Settings</b></summary>

<br>

In `~/.claude/settings.json`, under `"env"`:

| Name | What it does |
|---|---|
| `TOWER_HOME` | Another place than `~/control-tower` |
| `TOWER_CLAUDE`, `TOWER_CODEX` | The program's path, when Tower cannot find it |

</details>

<details>
<summary><b>What it reads, and what leaves your computer</b></summary>

<br>

Tower reads Claude Code's list of sessions, your open PRs through `gh`, what is left of your plans, and the token counts in the logs Claude Code and Codex keep on your computer. The overview goes into your Tower chat and nowhere else. Workers are Claude Code and Codex, and treat your code like your own chats do.

GPT reviews are read-only. When GPT builds, it can change files in the project it works in and use the internet, without asking at every step. It only builds in a git project or a folder where you had Tower start a job, and never where programs keep their settings, like `~/.ssh`.

`OPENAI_API_KEY` and `CODEX_API_KEY` are taken away before Codex starts, so a key on your computer is never billed. It uses what you signed in to Codex with.

</details>

## Good to know

Made and used every day on Windows, in VS Code. The tests pass on Linux too. Nobody has tried it on a Mac yet, so [tell me](https://github.com/Rasmus257/control-tower/issues) how it goes.

<details>
<summary><b>Working on the code</b></summary>

<br>

TypeScript that runs as it is. `src/` is the program, `hooks/` the panel, [`skills/tower/SKILL.md`](skills/tower/SKILL.md) what Tower is told.

```
npm test                 # the program, with stand-ins for claude, codex and gh
claude plugin test .     # the panel
claude --plugin-dir .    # try it
```

</details>

## License

[MIT](LICENSE). Logo outlines from [Lobe Icons](https://github.com/lobehub/lobe-icons). Not made by or tied to Anthropic or OpenAI.
