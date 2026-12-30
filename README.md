# entiendo

Spanish for "I understand". Keeps the code your AI writes easy to read and change: it scores each file from 1 to 10, and tells you when a change makes one worse. Use it from the terminal, or let an AI agent use it.

Your code is never uploaded: every check runs on your machine.

Works with JavaScript, TypeScript, Rust, Python, Go, Java and Lua.

## Install

You need Node 24 or newer, and Git.

```sh
npm install -g entiendo
```

To update, run `npm install -g entiendo@latest`, then restart your AI agent if it uses entiendo. `entiendo --version` shows the version you have, and [CHANGELOG.md](CHANGELOG.md) what is new.

### Coming from loupe

This project used to be called loupe, and was installed from a cloned folder. Links to the old GitHub address, and copies cloned from it, lead here. `.loupe.json` files still work. To switch to the new name:

```sh
npm install -g entiendo
claude mcp remove --scope user loupe      # only if you added it to Claude Code
claude mcp add --scope user entiendo -- entiendo-mcp
```

The old `loupe` command came from `npm link`. To remove it, run `npm uninstall -g @crisecheverria/loupe` before you pull or delete the old folder. If you already did, delete `loupe` and `loupe-mcp` from the `bin` folder inside `npm prefix -g`.

Then change `loupe` to `entiendo` in your `AGENTS.md`, `CLAUDE.md` and scripts.

## Everyday use

| I want to... | Run |
|---|---|
| Check a file | `entiendo src/app.ts` |
| Check my work before a commit | `entiendo --changed` |
| Check my branch before a pull request | `entiendo --branch origin/main` |
| Review someone else's branch | `entiendo --pr feature/search` |
| Find what to refactor first | `entiendo --hotspots` |
| Find code copied between files | `entiendo --duplicates` |
| Find code nothing uses | `entiendo --unused` |
| Find circular or forbidden imports | `entiendo --architecture` |
| See which worktrees change the same files | `entiendo --overlap` |

Checking a file lists the costliest problems first, each with a suggested fix.

In a terminal, entiendo shows what it is doing while you wait. Colors are for terminals only too, and `NO_COLOR=1` turns them off. Piped output stays clean.

Add `--json` for JSON output. `entiendo --help` lists every option.

`--changed` and `--branch` fail when a file gets worse, a new file scores below 9, or a file can't be read. `--branch` compares with origin's main branch unless you name another. A moved file is compared with its old self. `--pr` fetches the branch and checks it in a temporary folder, so your own files aren't touched.

Checking a file:

![entiendo src/shipping.js: the score, the costliest problems with a suggested fix, then each finding with its line](docs/review-file.svg)

Reviewing a branch, while it runs and when it is done:

![entiendo --pr feature/express, showing the step it is on](docs/progress.svg)

![entiendo --pr feature/express: what got worse, what was copied and what nothing uses](docs/review-branch.svg)

## Use it with an AI agent

**Claude Code**:

```sh
claude mcp add --scope user entiendo -- entiendo-mcp
```

**Other agents that support MCP** start the same local server. Many use a config like this one; check your agent's docs for where it goes:

```json
{
  "mcpServers": {
    "entiendo": { "command": "entiendo-mcp" }
  }
}
```

**Agents without MCP** can run the command. `entiendo --changed --json` is easy for them to read.

Agents don't always check their work on their own, so tell them to in `AGENTS.md`, `CLAUDE.md` or similar:

> Before you finish, run `entiendo --changed`. If a file got worse, fix it and run it again.

entiendo never uploads your code, but the agent you use may send it to its own AI service.

## What lowers a score

A file starts at 10 and loses points for:

- long, complex or deeply nested functions
- conditions with many `&&` and `||`
- functions with too many parameters
- repeated code, and functions that nearly copy another one
- very long files

Aim for 10. Treat findings as advice: two similar functions can be clearer than one with many options.

## Settings

Optional. Put a `.entiendo.json` at the root of the repository you check:

```json
{
  "limits": { "complexity": 12, "functionLoc": 90 },
  "ignore": ["legacy/", "**/*.stories.tsx"],
  "hotspots": { "excludeTests": true },
  "architecture": { "forbidden": [{ "from": "packages/ui/", "to": "packages/app/" }] },
  "unused": { "entries": ["src/worker.ts"], "library": false, "calledByName": ["handle*"] }
}
```

`unused.library` is about public code in Rust, Python, Go, Java and Lua. Say `true` for a library: public code nothing here uses is then left out. Say `false` for an application: public code only tests use is then reported too.

`unused.calledByName` names functions and methods in those languages that a framework finds by name, so nothing in your code calls them. `*` stands for any characters.

## Development

```sh
git clone https://github.com/crisecheverria/entiendo.git
cd entiendo
npm install
npm test
npm link         # makes the `entiendo` command run this copy
```

To release a version: describe it in `CHANGELOG.md`, run `npm version <patch|minor|major>`, then `git push --follow-tags`. GitHub tests the tagged version and publishes it to npm.

## Credits

The idea of scoring code this way comes from [CodeScene](https://codescene.com) and its Code Health metric. entiendo is a separate project with its own scoring, and isn't connected to CodeScene or endorsed by them. Its scores are not Code Health scores.

It builds on [ESLint](https://eslint.org), [eslint-plugin-sonarjs](https://github.com/SonarSource/SonarJS) and [tree-sitter](https://tree-sitter.github.io).

## License

[MIT](LICENSE)
