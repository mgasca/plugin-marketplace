# plugin-marketplace

A [Claude Code](https://docs.claude.com/en/docs/claude-code/plugins) plugin marketplace.

## Using this marketplace

```shell
/plugin marketplace add <owner>/<repo>     # or a local path / git URL
/plugin install <plugin-name>@plugin-marketplace
```

## Layout

```
.claude-plugin/
  marketplace.json      # marketplace catalog: lists every plugin
plugins/
  <plugin-name>/
    .claude-plugin/
      plugin.json       # plugin manifest
    commands/           # slash commands (optional)
    agents/             # subagents (optional)
    skills/             # skills (optional)
    hooks/hooks.json    # hooks (optional)
    .mcp.json           # MCP servers (optional)
```

## Adding a plugin

1. Create `plugins/<plugin-name>/.claude-plugin/plugin.json`:

   ```json
   {
     "name": "<plugin-name>",
     "description": "What the plugin does",
     "version": "0.1.0"
   }
   ```

2. Add its components (`commands/`, `skills/`, `agents/`, ...).
3. Register it in `.claude-plugin/marketplace.json`:

   ```json
   {
     "name": "<plugin-name>",
     "source": "./plugins/<plugin-name>",
     "description": "What the plugin does",
     "version": "0.1.0"
   }
   ```

4. Validate: `claude plugin validate .`

## CI

[`.github/workflows/test.yml`](.github/workflows/test.yml) runs on every push to `main` and every pull request. It finds each `deno.json` under `plugins/` that defines a `test` task (skipping `fixtures/`, `evals/` and `node_modules/`) and runs `deno task test` in that folder, one job per suite. A plugin's tests are picked up as soon as it adds such a `deno.json`; nothing in the workflow needs editing.

- List the suites locally: `.github/scripts/find-test-suites.sh`
- Deno version: [`.deno-version`](.deno-version)
- Branch protection: require the **Tests** check, which passes only when every suite does.
