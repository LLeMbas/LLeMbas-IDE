-- LLeMbas, built in. The plugin is the one in this repository's nvim/ directory, used through
-- its documented commands and setup; the agent is the LLeMbas CLI. Nothing about a server, a
-- model or a key is set here: they come from the CLI's sign-in.
local M = {}

M.loaded = false

--- Whether the agent's program can be started: `lembas` on PATH or where its installer puts it,
--- or whatever `cmd` was set to.
function M.has_cli()
  local ok, llembas = pcall(require, "llembas")
  if ok and type(llembas._command) == "function" then return llembas._command() ~= nil end
  return vim.fn.executable("lembas") == 1
end

--- The layout LLeMbas IDE starts with: all four bars. `lua/user/init.lua` changes it with
--- require("llembas").setup({ bars = { … } }); see |llembas-bars|.
M.bars = { top = true, bottom = true, tree = true, chat = true, tree_width = 26, chat_width = 42 }

function M.setup()
  local ok, llembas = pcall(require, "llembas")
  if not ok then
    table.insert(require("llembas_ide").problems, "llembas: the LLeMbas plugin is not installed")
    return
  end
  llembas.setup({
    -- Without the CLI the IDE is an editor and stays quiet: no suggestions are asked for.
    complete = { auto = M.has_cli() },
    -- The keys are the plugin's own table, mapped in both forms; an action that needs the agent
    -- says what is missing instead of failing when there is no CLI.
    keys = {
      prefix = "<Leader>l",
      guard = function()
        if M.has_cli() then return true end
        M.sign_in()
        return false
      end,
    },
    bars = vim.deepcopy(M.bars),
  })
  M.loaded = true
end

--- The plugin's version, or nil.
function M.version()
  local ok, llembas = pcall(require, "llembas")
  return ok and llembas.version or nil
end

--- Whether suggestions as you type are on.
function M.autocomplete_on()
  local ok, llembas = pcall(require, "llembas")
  return ok and type(llembas.config) == "table" and type(llembas.config.complete) == "table" and llembas.config.complete.auto == true
end

--- For the statusline: what LLeMbas is doing, in a few characters.
function M.status()
  if not M.loaded then return "", false end
  if not M.has_cli() then return "◈ no CLI", false end
  local ok, text = pcall(function() return require("llembas").statusline() end)
  text = (ok and type(text) == "string" and text ~= "") and text or "◈ LLeMbas"
  return text .. (M.autocomplete_on() and " · suggest on" or " · suggest off"), true
end

--- Signing in is the CLI's. With a plugin that offers :LLeMbasLogin that is used; otherwise the
--- one command to type is shown.
function M.sign_in()
  if vim.fn.exists(":LLeMbasLogin") == 2 then return vim.cmd("LLeMbasLogin") end
  local lines
  if M.has_cli() then
    lines = {
      "LLeMbas needs two things: a LLeMbas server, and a sign-in to it.",
      "",
      "In a terminal (<Space>tt opens one here), with your server's address:",
      "",
      "    lembas login https://your-server.example.org",
      "",
      "It shows a code to confirm in the browser. After that the chat (<Space>ll),",
      "asking about code and suggestions as you type work in this editor.",
      "The models and the permissions are your account's; nothing is set here.",
    }
  else
    lines = {
      "The LLeMbas CLI (the `lembas` command) is not installed.",
      "",
      "It is the agent this editor talks to. Everything else in the IDE works without it.",
      "To get it, run the installer again and answer yes to the CLI, or see",
      "",
      "    https://github.com/LLeMbas/LLeMbas-CLI",
      "",
      "Then sign in to your LLeMbas server:   lembas login https://your-server.example.org",
    }
  end
  require("llembas_ide.ui").page("Sign in to LLeMbas", lines)
end

--- Run a plugin command only when the plugin and the CLI are there; otherwise say what is missing.
function M.cmd(command)
  return function()
    if not M.loaded then return vim.notify("LLeMbas: the plugin is not installed", vim.log.levels.WARN) end
    if not M.has_cli() then return M.sign_in() end
    vim.cmd(command)
  end
end

return M
