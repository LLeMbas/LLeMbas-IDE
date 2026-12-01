-- The statusline and the line of open buffers.
local M = {}

local function active()
  local s = require("mini.statusline")
  local mode, mode_hl = s.section_mode({ trunc_width = 100 })
  local git = s.section_git({ trunc_width = 60 })
  local diff = s.section_diff({ trunc_width = 80 })
  local diagnostics = s.section_diagnostics({ trunc_width = 80 })
  local lsp = s.section_lsp({ trunc_width = 100 })
  local filename = s.section_filename({ trunc_width = 140 })
  local fileinfo = s.section_fileinfo({ trunc_width = 120 })
  local llembas, live = require("llembas_ide.llembas").status()
  if s.is_truncated(70) then llembas = "" end
  return s.combine_groups({
    { hl = mode_hl, strings = { mode } },
    { hl = "MiniStatuslineDevinfo", strings = { git, diff, diagnostics, lsp } },
    "%<",
    { hl = "MiniStatuslineFilename", strings = { filename } },
    "%=",
    { hl = live and "LLeMbasIdeStatus" or "LLeMbasIdeStatusOff", strings = { (llembas:gsub("%%", "%%%%")) } },
    { hl = "MiniStatuslineFileinfo", strings = { fileinfo } },
    { hl = mode_hl, strings = { "%l:%v" } },
  })
end

function M.setup()
  require("mini.statusline").setup({
    use_icons = false,
    content = { active = active },
  })
  require("mini.tabline").setup({ show_icons = false })
end

return M
