# Changelog

## 0.2.0

The first version on npm.

- loupe is now called entiendo. The commands are `entiendo` and `entiendo-mcp`, and settings go in `.entiendo.json`; `.loupe.json` still works.
- `entiendo --version` prints the version.
- A moved file is compared with its old version, so moving a file no longer fails the check.
- A file that can't be read fails `--changed` and `--branch`. Before, the check passed without it.
- `--branch` and the MCP tools find the main branch themselves, instead of assuming it is called `main`.
- `--unused` looks for real uses of Rust, Python, Go, Java and Lua code, instead of any mention of its name. It also reports code only tests use.
- New settings: `unused.library` and `unused.calledByName`.
- Java: reads qualified record patterns, module imports and code before `super(...)`.
