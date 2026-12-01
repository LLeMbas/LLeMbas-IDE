# Third-party software in LLeMbas IDE

LLeMbas IDE itself is MIT (see `LICENSE`). It does not carry the software below in its repository or
its release: `install.sh` fetches each piece from its own home at exactly the version or commit
named here and checks it (a SHA-256 for Neovim, the commit hash for everything fetched with git).
Each keeps its own licence, which is in its directory after installation. Only permissively
licensed software is used; each licence below was read in the project's own licence file at the
pinned commit.

## Neovim

| Name | From | Licence | Pinned |
|---|---|---|---|
| Neovim | https://github.com/neovim/neovim/releases | Apache-2.0 (and the Vim licence for code from Vim) | release v0.12.7, SHA-256 per platform in `neovim.sha256` |

## Plugins (`plugins.lock`)

| Name | From | Licence | Pinned commit | What the IDE uses it for |
|---|---|---|---|---|
| mini.nvim (v0.18.0) | https://github.com/nvim-mini/mini.nvim | MIT | `1345d191bb3da9c7b0e977f4387c5761f9bff68d` | file explorer, fuzzy finder, key hints, statusline and tabline, git signs and hunks, surround, autopairs, sessions, buffer removal |
| blink.cmp (v1.10.2) | https://github.com/Saghen/blink.cmp | MIT | `78336bc89ee5365633bcf754d93df01678b5c08f` | the completion menu (language server, paths, buffer words), with its Lua matcher: no binary is downloaded |
| conform.nvim (v9.1.0) | https://github.com/stevearc/conform.nvim | MIT | `3543d000dafbc41cc7761d860cfdb24e82154f75` | format on demand with the formatters installed on the machine |
| nvim-lspconfig (v2.13.0) | https://github.com/neovim/nvim-lspconfig | Apache-2.0 | `4648fd8ba5c678d7e2db75ae44ffac269bb589d8` | the start commands and root markers of language servers, for Neovim's built-in client |
| nvim-treesitter (master) | https://github.com/nvim-treesitter/nvim-treesitter | Apache-2.0 | `cf12346a3414fa1b06af75c79faebe7f76df080a` | its highlight queries only, with the compiled grammars; its installer and commands are not loaded |

## Treesitter grammars (`parsers.lock`)

Compiled on the machine at install when a C compiler is there; the revisions are the ones
nvim-treesitter's `lockfile.json` names at the commit above.

| Language | From | Licence | Pinned commit |
|---|---|---|---|
| bash | https://github.com/tree-sitter/tree-sitter-bash | MIT | `0c46d792d54c536be5ff7eb18eb95c70fccdb232` |
| c | https://github.com/tree-sitter/tree-sitter-c | MIT | `2a265d69a4caf57108a73ad2ed1e6922dd2f998c` |
| css | https://github.com/tree-sitter/tree-sitter-css | MIT | `6e327db434fec0ee90f006697782e43ec855adf5` |
| go | https://github.com/tree-sitter/tree-sitter-go | MIT | `5e73f476efafe5c768eda19bbe877f188ded6144` |
| html | https://github.com/tree-sitter/tree-sitter-html | MIT | `cbb91a0ff3621245e890d1c50cc811bffb77a26b` |
| javascript | https://github.com/tree-sitter/tree-sitter-javascript | MIT | `6fbef40512dcd9f0a61ce03a4c9ae7597b36ab5c` |
| json | https://github.com/tree-sitter/tree-sitter-json | MIT | `46aa487b3ade14b7b05ef92507fdaa3915a662a3` |
| lua | https://github.com/MunifTanjim/tree-sitter-lua | MIT | `db16e76558122e834ee214c8dc755b4a3edc82a9` |
| markdown | https://github.com/MDeiml/tree-sitter-markdown (`tree-sitter-markdown/`) | MIT | `413285231ce8fa8b11e7074bbe265b48aa7277f9` |
| markdown_inline | https://github.com/MDeiml/tree-sitter-markdown (`tree-sitter-markdown-inline/`) | MIT | `413285231ce8fa8b11e7074bbe265b48aa7277f9` |
| python | https://github.com/tree-sitter/tree-sitter-python | MIT | `710796b8b877a970297106e5bbc8e2afa47f86ec` |
| query | https://github.com/nvim-treesitter/tree-sitter-query | Apache-2.0 | `930202c2a80965a7a9ca018b5b2a08b25dfa7f12` |
| rust | https://github.com/tree-sitter/tree-sitter-rust | MIT | `e86119bdb4968b9799f6a014ca2401c178d54b5f` |
| toml | https://github.com/tree-sitter-grammars/tree-sitter-toml | MIT | `64b56832c2cffe41758f28e05c756a3a98d16f41` |
| tsx | https://github.com/tree-sitter/tree-sitter-typescript (`tsx/`) | MIT | `75b3874edb2dc714fb1fd77a32013d0f8699989f` |
| typescript | https://github.com/tree-sitter/tree-sitter-typescript (`typescript/`) | MIT | `75b3874edb2dc714fb1fd77a32013d0f8699989f` |
| vim | https://github.com/neovim/tree-sitter-vim | MIT | `11b688a1f0e97c0c4e3dbabf4a38016335f4d237` |
| vimdoc | https://github.com/neovim/tree-sitter-vimdoc | Apache-2.0 | `2694c3d27e2ca98a0ccde72f33887394300d524e` |
| yaml | https://github.com/tree-sitter-grammars/tree-sitter-yaml | MIT | `1805917414a9a8ba2473717fd69447277a175fae` |

## Not installed by the IDE

The LLeMbas CLI is offered by the installer and installed by the CLI's own installer, which checks
its release signature. Language servers and formatters are never installed: the IDE uses the ones
already on the machine.
