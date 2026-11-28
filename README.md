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
