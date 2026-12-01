-- The LLeMbas IDE mark as text: the mallorn leaf with the editor's angle brackets, drawn in
-- half blocks from the product icon. Each row is { leaf, sign }: two colours, one picture.
local M = {}

M.name = "LLeMbas IDE"
M.mark = {
  { "         ▄▄▄▄▄     ", "" },
  { "     ▄▄███████     ", "" },
  { "    ▄████████      ", "" },
  { "   ▄████████▀      ", "" },
  { "   ███████▀        ", "" },
  { "   ███▀▀▀          ", "" },
  { " ▄▀         ", "▄▄ ▄▄  " },
  { "▀         ", "▄█▀   ▀█▄" },
  { "           ", "▀█▄ ▄█▀ " },
}
-- The welcome line: the one place the road shows.
M.welcome = "Waybread for the code ahead."

return M
