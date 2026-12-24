# Coywolf Pack: rules for AI coding agents

These rules apply to every coding agent (Claude Code, Codex, and others). More than one agent can work on Coywolf Pack (`@coywolf/emdash`) at the same time, so each agent works in its own git worktree on its own branch. Read `README.md` and the module's page in `docs/` before you change code.

## Folders

| Folder | What it is |
| --- | --- |
| `~/Code/coywolf-pack` | The main clone, on `main`. It is for the owner and for merges only. Do not edit files, commit, or switch branches in it. |
| `~/Code/_worktrees/coywolf-pack/<branch>` | One worktree for each agent task (`/` in the branch name becomes `-`). |
| `~/Claude/coywolf-pack` | The old folder (before 2026-12-18). Do not use it. It stays until the owner says to delete it. |
| `~/Code/bin/wt` | The helper that makes, lists, and removes worktrees. |

## Start a task

1. Make a worktree on a new branch from `origin/main`. The helper fetches first.

   ```bash
   ~/Code/bin/wt new coywolf-pack <agent>/<task>
   ```

   `<agent>` is your name in lower case (`claude`, `codex`). `<task>` is a few words with hyphens, for example `claude/redirects-import`.
2. Work only in that folder. Never edit another worktree, never check out a branch that another worktree has, and never change the main clone.
3. Run `npm ci` in the new worktree. Each worktree has its own `node_modules`.
4. Claude Code sessions can also make their worktree in `.claude/worktrees/` of the main clone. The same rules apply there.

## Tests and data

- The tests make their own in-memory SQLite databases (`DatabaseSync(":memory:")`), so worktrees never share test data. Pack code has no dev server: try a change on a site from that site's own worktree.
- Never point a test or a script at a live site's D1 or R2.

## Finish a task

1. Commit on your branch. Stage only the files that you changed on purpose (never `git add -A`).
2. Bring the branch up to date, then run the checks that CI runs: `npm run typecheck` and `npm test` (`.github/workflows/ci.yml`; CI also runs them against the newest EmDash release).

   ```bash
   git fetch origin && git rebase origin/main
   ```

3. Push the branch and open a draft pull request. `main` accepts only a commit that passed the `CI passed` check, and CI runs only on pull requests and on `main`.

   ```bash
   git push -u origin <branch>
   ```

   ```bash
   gh pr create --draft --fill
   ```

4. Wait until `CI passed` is green on the pull request (`gh pr checks <number> --watch`). Then show the owner the pull request and what changed, and ask for approval. Do not merge the pull request on GitHub.
5. After the owner approves, fast-forward `main` in the main clone to the branch, and push it. GitHub accepts the push because the same commit passed CI, and it marks the pull request as merged.

   ```bash
   git -C ~/Code/coywolf-pack pull --ff-only
   ```

   ```bash
   git -C ~/Code/coywolf-pack merge --ff-only <branch>
   ```

   ```bash
   git -C ~/Code/coywolf-pack push origin main
   ```

   If the fast-forward fails, `main` moved. In the worktree, rebase the branch on `origin/main` again, run the checks again, push the branch with `git push --force-with-lease`, wait for `CI passed` again, and try again. Never force-push `main`.
6. A push to `main` publishes nothing. Watch its CI run (`gh run list --workflow ci.yml --branch main`) until `CI passed` is green. A release (version tag, GitHub release, npm) is a separate step, done with the owner's OK: see `docs/releasing.md`.
7. Remove the worktree, the branch, and the branch on GitHub (skip the last command if GitHub already deleted it):

   ```bash
   ~/Code/bin/wt rm coywolf-pack <branch>
   ```

   ```bash
   git -C ~/Code/coywolf-pack branch -d <branch>
   ```

   ```bash
   git -C ~/Code/coywolf-pack push origin --delete <branch>
   ```

The sites move to a new Pack version through their own pull requests (the Pack rollout), not from this repository.

## Option menus

This rule applies to every `<select>` and every custom dropdown trigger:

- Never leave the caret tight against the right edge. Keep clear space between the caret and the right border, at least the caret's own width (about 10px).
- Reserve enough `padding-inline-end` for the caret, that space, and a visible gap before the caret, so that long selected text never touches or overlaps it. Cut long text with an ellipsis before the caret.
- Check it with the longest option at a narrow width.
