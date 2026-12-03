# Rules both editors keep

The Neovim plugin (Lua) and the VS Code extension (JavaScript) each carry their own copy of a few
small rules. These files are the cases both copies must answer the same way: data, read by
`nvim/tests/rules.lua` and `vscode/tests/rules.test.js`. A rule changed in one editor fails here
until the other follows.

| File | The rule |
|---|---|
| `versions.json` | which of two versions is newer, and what is no version at all |
| `private_files.json` | which files look like they hold secrets, and what counts as inside a folder |
| `server_address.json` | what may be handed to `lembas login` as the server's address |
| `login_events.json` | the events of `lembas login --json`, whatever pieces its output arrives in |
| `rpc_lines.json` | which messages survive a line that is longer than the reader keeps |
| `openable.json` | which shown files may be opened, by their first bytes and their name |
