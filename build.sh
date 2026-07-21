#!/usr/bin/env bash
# Local CI: static validation + the byte/state unit test. The deployable package
# is produced by the SuuntoPlus Editor (Build / Deploy to Watch), which compiles
# this source folder — not by this script.
set -euo pipefail
cd "$(dirname "$0")"
echo "== validate =="
node validate.js
echo "== unit test =="
node test.js
