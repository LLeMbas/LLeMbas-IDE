#!/bin/sh
# The extension's tests: the parts that need no editor, against the stand-in agent
# (tests/fake_agent.py) and, when its source is at hand, the LLeMbas CLI itself.
# Needs Node 18 or newer and python3. Nothing here starts VS Code.
set -eu
cd "$(dirname "$0")/.."
exec node --test vscode/tests/*.test.js
