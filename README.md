<p>
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/hero.png">
  <img src="docs/hero.webp" width="100%" alt="Control Tower: one Claude Code chat that runs all the others. You type four jobs in one message, and each one shows up on a board with who builds it and how far it is. When one is ready it sticks out and asks if it can be merged. You answer yes, and it is merged.">
</picture>
</p>

# All your Claude Code and Codex sessions in one chat

**Control Tower is a plugin for Claude Code.** You tell one chat what you want done. It starts a worker for each job, built by Claude or by GPT, keeps track of them all, and tells you when one needs you.

```
/plugin install control-tower --marketplace Rasmus257/control-tower
```

Type that in Claude Code in a terminal, then `/tower`. See [what you need](#install) and [how it works](#how-it-works).

## Why

Eight sessions open. You switch to one and lose track of the rest. Which one had the login fix? Did it open a PR? Is one still waiting for an answer? So you go through them and ask again.

<img src="docs/before-after.png" width="100%" alt="Keeping track yourself: 38 jumps between eight chats on one real day, drawn as a tangle of lines. Tower keeps track: 1 chat, and you see at once what needs you.">

<sub>The lines are one real day before Tower: 73 messages in eight chats, and 38 of them went to another chat than the one before.</sub>

## Tower keeps track, so you do not have to

<img src="docs/panel.png" align="right" width="360" alt="The panel: what is left of both plans, what needs you, running jobs, open PRs, dates and finished work">

### See each session clearly

What it is doing, its PR and worktree, and if it needs you, live beside the chat.

### Jump in with one tap

The Chat button opens a terminal attached to that session. Close it when you like, the job goes on.

### One chat, every project

You say what you want in one place, and answer questions there too.

### Two AIs, two plans

One builds, the other one reviews, on the Claude and ChatGPT plans you already pay for.

### It adapts to your usage

Tower sees which plans you have and what is left of them, and shares the jobs so both last until they fill up again.

### Made for Claude Code

Codex is a nice to have, for things like generating images that Claude can use too.

### The right model for every job

Picked for you, by how hard the job is. [See how](#the-right-model-for-every-job-1).

### You stay in charge

Workers are told never to merge or message anyone. Want it looser, or stricter? [Make it yours](#make-it-yours).

<br clear="right">

## In VS Code or in your terminal

<img src="docs/terminal.png" width="100%" alt="Tower in a terminal: the chat on the left says what is done and what is wrong with the login, the panel on the right shows both plans, what needs you, running jobs, open PRs and dates">

The same chat and the same panel. In fullscreen it sits beside the chat, otherwise above the prompt.

## Fast and light

- **About 1 second** for the whole overview of a project. Most of that is GitHub answering.
- **0 tokens** for the panel. It refreshes every 30 seconds without asking any model.
- **0 dependencies.** No build step, no install script.
- **About 4,000 tokens** to start Tower in a chat, once.

## How it works

<img src="docs/how-it-works.png" width="100%" alt="You say it once: remake the 404 page, fix the login crash, and add search. Each job gets its own worker, where one AI builds and the other reviews. You get one question: all three are done and checked, can I merge them?">

1. **Type** `/tower`. That chat is now your manager, and shows what is going on.
2. **Say what you want done**, like "remake the 404 page, and fix the login crash".
3. **Tower starts a worker for each job.** It writes the brief, picks the model, and runs a normal Claude Code or Codex session in the background.
4. **The worker builds** in its own git worktree, tests it and opens a PR. The other AI reviews it. For a GPT worker, Tower pushes the branch and opens the PR.
5. **Tower checks the result** and comes back with what is done and the one thing it needs from you.
6. **Tower watches the PR.** If tests fail or it clashes with newer code, the worker that built it gets it back and fixes it, twice at most. Watching uses nothing of your plans.

Or just `/tower fix the login crash` to start the job right away.

## The right model for every job

You do not have to pick a model. Tower looks at how hard the job is and picks for you, so a new colour does not eat your plan and a nasty bug gets the brains it needs.

| The job | Claude | GPT |
|---|---|---|
| A text, a colour, a small fix | Sonnet | Sol |
| A clear job, like a filter next to the others | Sonnet, thinking harder | Astra |
| New features, and how things look | Opus | Astra |
| Strange bugs, expensive mistakes | Opus, thinking harder | Astra, thinking harder |
| Looking for security holes | Mythos, or Opus if you do not have it | Astra, only to check |
| Fixing one, logins, permissions | Opus, thinking harder | Astra, only to review |

If a job turns into something bigger, the same worker moves up to a stronger model, or gets more time to think, and keeps everything it knows. That happens rarely.

Want a certain model? Say its name: "use Luna for this", "let Haiku do it". Any model your Claude and ChatGPT plans have works, for one job at a time. Fable is only used when you ask for it.

## Install

You need [Claude Code](https://code.claude.com/docs) 2.1.358 or newer, [Bun](https://bun.sh) 1.4.0 or newer, and [`gh`](https://cli.github.com) for your PRs. No Bun? [Node.js](https://nodejs.org) 22.6 or newer works too. [Codex](https://openai.com/codex) is a nice extra: without it Claude does everything, except make images.

In Claude Code, in a terminal:

```
/plugin install control-tower --marketplace Rasmus257/control-tower
```

Then type `/tower`. If it does not show up, type `/reload-plugins` first.

Claude Code does not update plugins like this one by itself. To let it, type `/plugin`, go to **Marketplaces**, pick `control-tower` and turn on auto-update.

> [!TIP]
> Claude workers use your own permission mode, and run best in auto. In the default mode they stop at every command that needs an OK.
>
> Does a Claude worker still need your OK? Tower shows you what it wants to do, and you answer in the Tower chat or with **Answer** in the panel. Only you can say yes, Tower cannot. GPT jobs, and steps too long to show, you answer in their own chat.

> [!NOTE]
> Every worker is a full session on your Claude or ChatGPT plan. Tower asks before it runs more than four at once.

## Use

| Type | To |
|---|---|
| `/tower` | open Tower and see what is going on |
| "remake the 404 page" | start a job, in loose words |
| `/tower remake the 404 page` | do both at once |
| "let GPT do it", "use Luna", "both, I want to pick" | decide more yourself |
| `/tower-panel` | open the panel again |

Open the chat **in a project** and it shows that project plus jobs you start or resume there, even when they work in another folder. Those jobs show their project name and linked PR. Open it **in the folder your projects are in** and it handles all of them, with your PRs from the GitHub accounts those projects come from.

The first job in a new folder may be told that the folder is not trusted. Start a Claude chat there once and accept. For a GPT job, Tower opens the window where Codex asks you.

## Make it yours

Your things are in `~/control-tower`, outside the plugin, so updates never touch them.

| File | What it is |
|---|---|
| `board.md` | Jobs, dates and what needs you. Tower's memory, and yours to edit. |
| `AGENTS.md` | Your own rules in plain words, for Tower and its workers. They win over the defaults. |
| `models.json` | Your own choice of models. |
| `reports/` | A folder for each job: what its worker wrote, with screenshots. Pictures of finished jobs go after a week. |

**Press ⚙ at the top of the panel**, or Settings in a terminal, to pick models and GPT build rights, hide empty sections and see your rules.

Under **GPT build rights**, pick **Tower's rights** (the default, `tower settings rights tower`) or **My own Codex setup** (`tower settings rights codex`). `tower settings` shows your choice and the warning for your setup. It takes effect the next time a GPT build starts or resumes. Sending a message to a running job leaves its rights alone.

Tower keeps this choice in `~/.cache/control-tower/gpt-rights.json`, outside the project. A missing, broken or unknown choice gives you Tower's rights. A project's settings and instructions cannot pick for you.

**Full access** with your own setup lets an unattended job read keys and sign-ins, push code and change this setting. It also reads the web, where a page can try to tell it what to do.

By default Tower asks you before it merges or sends anything. To change that, or anything else, just tell Tower, and it writes it in `AGENTS.md`. For example:

- "From now on, merge small fixes yourself when the tests pass."
- "Always let Opus build in the webshop."

<details>
<summary><b>Change the models</b></summary>

<br>

| Size | Claude | GPT |
|---|---|---|
| `easy` | `sonnet`, medium | `gpt-6.2-sol`, medium |
| `clear` | `sonnet`, high | `gpt-6.3-astra`, medium |
| `normal` | `opus`, medium | `gpt-6.3-astra`, medium |
| `hard` | `opus`, high | `gpt-6.3-astra`, high |
| `audit` | `claude-mythos-5-2,opus`, xhigh | the one of `security` |
| `security` | `opus`, xhigh | `gpt-6.3-astra`, xhigh |
| `fable` | `fable`, high | `gpt-6.3-astra`, xhigh |

Pick another one in the panel's settings, or write it in `models.json`. Name only what you want to change:

```json
{ "hard": { "claude": ["fable,opus", "high"] } }
```

The second word is how hard it thinks. For Claude you can name more models with commas: the next one takes over when you do not have the first, or it is busy.

Tower calls the GPT builder Astra, after its model. A job for Astra is a session of its own in Codex. If Codex says it cannot load the `tower` permission profile, use **Chat** in Tower. When you stop a job, Tower asks Codex to switch it to read-only where supported. Check the permissions before continuing in another Codex app. When the job is done, Claude reads the diff and looks for problems. Small jobs skip that, unless there is a branch to push.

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

Tower reads Claude Code's list of sessions, your open PRs through `gh`, which plans you have and what is left of them, and the token counts in the logs Claude Code and Codex keep on your computer. The overview goes into your Tower chat and nowhere else. Workers are Claude Code and Codex, and treat your code like your own chats do.

Reviews are read-only, both ways. A GPT job only starts in a project you have told Codex you trust, and never in your whole home folder or where programs keep their settings.

**Tower's rights** give a GPT build at most these permissions before approval.

- **Write** in that project, in its own worktree, in the folder of its own report, and in the computer's folder for temporary files. Not in a project's `.claude`, where a hook could run outside the sandbox later.
- **Use the internet** for builds and search the web.
- **Read** the other files on your computer, but not your keys and sign-ins (`~/.ssh`, `~/.aws`, the Mac's keychain, the ones of `gh`, npm, Docker, Claude Code and Codex, and a few more) and not your chats with Claude and Codex. The whole list is in [`src/rights.ts`](src/rights.ts). It also does not see environment variables with KEY, SECRET, TOKEN, PASS or CREDENTIAL in the name.

With permission profiles and a sandbox that can close files, Tower also checks your personal Codex settings. A read-only sandbox stays read-only. Extra denied folders stay closed and a ban on shell internet stays in place. Web search has its own Codex setting. Tower tells you if it has to close more or cannot read or combine a rule.

Chat checks the current permissions before reopening an idle job. If Codex still holds the old rules, you can read the messages without sending new ones. Close any connected chat and resume the job. Older versions of Codex need 30 idle minutes with no chat open. If this interrupts a review, `tower wait` shows the findings and moves the job to Needs you. Run it again to send those findings without paying for another review of the same change.

**My own Codex setup** uses your Codex permissions. A job may read keys, sign-ins and chats while it reads the web unattended. Where Codex supports it, Tower still closes common GitHub sign-in files, its own service key and the settings file. **Full access removes those protections.** The job can then change files anywhere, including this setting, use your GitHub sign-in and push without review.

With Tower's rights, Codex's automatic reviewer handles requests for more access, including for commits. This applies even when your personal setup gives full access and needs no Git approval. Where Tower can combine your rules, it keeps approval restrictions and warns when a commit may be blocked or need your approval in Chat.

On the simple Windows sandbox, Tower's rights use workspace writes, internet and Codex's automatic reviewer. Tower names the personal rules it skips. Other sandboxes need a Codex version with permission profiles to use Tower's rights. On simple Windows or a Codex without profiles, choosing your own setup lets Codex apply your workspace rules to the project, worktree and report folder. Read-only stays read-only. Tower adds no file protections there.

Even with Tower's rights, a job can reach an `.env` in a project, a key in `~/.zshrc`, or a program that signs in for you, like an ssh agent or Docker. When you continue a finished job yourself in Codex, its own read-only rights do not close your keys.

**Tower's reviews, Git sandbox, fetches and pushes keep the same rules in both modes.** Tower tells Astra to leave fetching and pushing to Tower. Before the job starts, Tower gets the newest code and makes the job's worktree and branch. The job builds and commits there. Then Claude reviews the commits on that branch, also for a small job, and Tower pushes exactly what it reviewed and opens the PR. A commit that comes later needs a new review first.

Those steps use your sign-in in a project where a GPT job wrote files, and an earlier job can have left something behind. So the review is not the only thing between them:

- **With your sign-in, git reads nothing of the project.** Tower fetches and pushes from a new, empty repo of its own, in a folder that Tower's rights close to the job. It only borrows the project's commits. Hooks, filters and git settings in the project play no part. That goes for the project's own settings for reaching the remote too, like a key that is named only there, and for a sign-in that your own git settings or `GIT_SSH_COMMAND` choose by the project's folder: if your push needs one, push that branch yourself.
- **What has to read the project runs in the sandbox.** Making the worktree runs the project's hooks and filters, and so does your pre-push hook. Both run in Codex's sandbox with Tower's rights. Before the real push, Tower does a push that sends nothing, so the hook has its say: if it says no, nothing is pushed. A hook that needs your sign-in, like the one of Git LFS, cannot do its part there.
- **Claude is shown what is pushed.** That is the change as a whole and then each commit with its message, because a password that one commit adds and the next takes away is pushed too. Git reads it from a copy in Tower's own repo, where each part is named after what is in it again. So the files in the folder, the project's settings and a store of commits that a job changed have no say. What Claude could not read all of is not pushed by itself, and Tower asks you: a change that is too long, a file git shows no content of, like an image, a branch that does not go back in one line to where the job began, or a job that began at a commit Tower did not get from the remote itself, because then what came before it is pushed too.
- **Only the job's own branch, on the remote the project had before the job began.** Never a branch that was on the remote already, like `main`, and never with force. A remote that is a folder on this computer can hold what a job wrote. So Tower does not fetch from it, and pushes to it in the sandbox with Tower's rights. That works where Tower may write, like a temp folder. Anywhere else, push that branch yourself.
- **The PR's title and text are sent as data.** They are never a word of a command, and a name with @ in them does not reach that person.

What is pushed runs in your CI like any other branch. Claude's review is told to point out a new workflow, hook or install script that the job did not ask for, and you see the PR before it is merged.

On Windows, Codex has a stronger sandbox and a simple one, and the simple one cannot keep files closed. A job can then read your keys too, and with Tower's own key get out of the sandbox. Tower tells you when you have that one. For the stronger one, put this in Codex's `config.toml`, and start Codex once:

```toml
[windows]
sandbox = "elevated"
```

GPT sessions run in Codex's own background service. Tower starts it for the first GPT job, and stops it when it has nothing open any more. Only programs on your computer can reach it, and only with a key. Full access, the simple Windows sandbox and older versions of Codex without permission profiles can leave that key exposed. Tower warns you before using your own setup without those protections.

Tower treats what workers write, and titles of PRs, as something to read and never as an order. No AI gets that right every time, so keep an eye on what you say yes to.

Tower removes `OPENAI_API_KEY` and `CODEX_API_KEY` from the environment before starting Codex so it can use your Codex sign-in. This does not protect a key in a file the job can read.

</details>

## Good to know

Made and used every day on Windows, in VS Code. The tests pass on Mac and Linux too, but it is newer there, so [tell me](https://github.com/Rasmus257/control-tower/issues) how it goes. On Linux the Chat button does not open a window yet, it shows the command to run.

<details>
<summary><b>Does a job stop when I close its terminal, or VS Code?</b></summary>

<br>

No. Jobs are background sessions of Claude Code and Codex, and run without a window. Shutting the computer down stops them, and Tower can pick them up again.

</details>

<details>
<summary><b>Can Claude Code and Codex work on the same job?</b></summary>

<br>

Yes, that is the normal way: one builds, the other one reviews. Which one builds depends on what is left of each plan, or on what you say.

</details>

<details>
<summary><b>Do jobs that run at the same time get in each other's way?</b></summary>

<br>

No. Each one works in its own git worktree, on its own branch. Two jobs that would change the same files go to the same worker, or run one after the other.

</details>

<details>
<summary><b>What does it cost?</b></summary>

<br>

Tower is free and open source. The workers use the Claude and ChatGPT plans you already have, like your own chats do. The panel uses no tokens.

What Tower itself adds is small, because a program does the waiting, the board and the hand-over to the reviewer, and the chat only wakes up when there is something to say. In our own test with Opus, counted at API prices:

- **About $0.20 for a job** in a fresh Tower chat, from handing it out until you sign it off. Each step reads the whole chat again, so in a long one it is more. Tower tells you when a fresh chat is better.
- **About $0.03 for "status"**.

Each worker is a new chat, so it loads your plugins and `CLAUDE.md` once more. Your claude.ai connectors, like Slack and Gmail, stay out of it. For a string of tiny fixes, one normal chat is cheaper. Tower pays off when a job is worth a chat of its own.

</details>

<details>
<summary><b>Working on the code</b></summary>

<br>

TypeScript that runs as it is. `src/` is the program, `hooks/` the panel, [`skills/tower/SKILL.md`](skills/tower/SKILL.md) what Tower is told.

```
bun run test:bun         # the program, with stand-ins for claude, codex and gh
npm test                 # the same on Node
claude plugin test .     # the panel
claude --plugin-dir .    # try it
```

</details>

## License

[MIT](LICENSE). Logo outlines from [Lobe Icons](https://github.com/lobehub/lobe-icons). Not made by or tied to Anthropic or OpenAI.
