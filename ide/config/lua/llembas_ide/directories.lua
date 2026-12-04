-- A directory opened like a file — `llembas-ide .`, `llembas-ide src/`, `:e src/` — goes to the
-- tree, the left bar. Neither netrw nor mini.files takes it over: either one would open a second
-- explorer over the bars. mini.files stays on <Space>E, asked for by name.
--
-- At the start the directory becomes the working directory, so the tree is rooted there and the
-- start screen shows. Later it is opened in the tree and the focus goes there; the window keeps
-- what it showed before. Without the bars, or for a directory outside the tree, it is mini.files.
local M = {}

--- The directory `buf` names, as a full path, or nil when it is not a directory.
function M.dir_of(buf)
  local name = vim.api.nvim_buf_get_name(buf)
  if name == "" or vim.bo[buf].buftype ~= "" then return nil end
  if vim.fn.isdirectory(name) == 0 then return nil end
  return vim.fs.normalize(vim.uv.fs_realpath(name) or name)
end

--- The directory the editor was started with, alone (`llembas-ide .`), or nil.
function M.start_dir()
  if vim.fn.argc() ~= 1 then return nil end
  local arg = vim.fn.argv(0)
  if type(arg) ~= "string" or vim.fn.isdirectory(arg) == 0 then return nil end
  return vim.fs.normalize(vim.uv.fs_realpath(arg) or arg)
end

local function layout_on()
  local ok, layout = pcall(require, "llembas.layout")
  return ok and layout.options().on == true
end

--- Put something else in `win` instead of the directory buffer `buf`, then wipe `buf`: the file
--- shown before, when there was one, else an empty buffer.
local function replace(win, buf)
  if not vim.api.nvim_win_is_valid(win) then return end
  local alt = vim.fn.bufnr("#")
  if alt > 0 and alt ~= buf and vim.api.nvim_buf_is_valid(alt) and vim.bo[alt].buflisted and M.dir_of(alt) == nil then
    vim.api.nvim_win_set_buf(win, alt)
  else
    local empty = vim.api.nvim_create_buf(true, false)
    vim.api.nvim_win_set_buf(win, empty)
  end
  if vim.api.nvim_buf_is_valid(buf) then pcall(vim.api.nvim_buf_delete, buf, { force = true }) end
end

--- The directory buffer `buf`, entered in `win` after the start: shown in the tree.
function M.open_later(buf, win)
  local dir = M.dir_of(buf)
  if not dir then return end
  replace(win, buf)
  if layout_on() then
    local layout, tree = require("llembas.layout"), require("llembas.tree")
    if not tree.is_open() then layout.toggle("tree", true) end
    if tree.show_dir(dir) then return layout.focus("tree") end
  end
  local ok, files = pcall(require, "mini.files")
  if ok then
    files.open(dir)
  else
    vim.notify(dir .. " is a directory", vim.log.levels.INFO)
  end
end

--- At the start: the directory argument becomes the working directory, and its buffer goes.
function M.open_at_start()
  local dir = M.start_dir()
  if not dir then return false end
  vim.cmd.cd(vim.fn.fnameescape(dir))
  for _, b in ipairs(vim.api.nvim_list_bufs()) do
    if M.dir_of(b) then
      for _, w in ipairs(vim.fn.win_findbuf(b)) do
        vim.api.nvim_win_set_buf(w, vim.api.nvim_create_buf(true, false))
      end
      pcall(vim.api.nvim_buf_delete, b, { force = true })
    end
  end
  -- The empty buffer counts as a start without a file: no argument is left to name.
  pcall(vim.cmd, "silent! argdelete *")
  vim.g.llembas_ide_started_in_dir = dir
  return true
end

function M.setup()
  local group = vim.api.nvim_create_augroup("llembas_ide_directories", { clear = true })
  -- Registered before the start screen's own VimEnter, so that it sees an empty start.
  vim.api.nvim_create_autocmd("VimEnter", { group = group, once = true, callback = M.open_at_start })
  vim.api.nvim_create_autocmd("BufEnter", {
    group = group,
    callback = function(ev)
      if vim.v.vim_did_enter ~= 1 or not M.dir_of(ev.buf) then return end
      local win = vim.api.nvim_get_current_win()
      vim.schedule(function()
        if vim.api.nvim_buf_is_valid(ev.buf) then M.open_later(ev.buf, win) end
      end)
    end,
  })
end

return M
