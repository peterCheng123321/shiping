#!/bin/bash
set -euo pipefail

if [[ "$(/usr/bin/uname -s)" != Darwin || ! -x /usr/bin/sandbox-exec ]]; then
  printf '%s\n' 'test:sandbox requires macOS Seatbelt.' >&2
  exit 1
fi

source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
if [[ ! -d "$source_dir/node_modules" ]]; then
  printf '%s\n' 'Run npm ci to prepare the dependencies for this checkout.' >&2
  exit 1
fi

node_command="$(command -v node)"
npm_command="$(command -v npm)"
node_binary="$(/usr/bin/env -i OPENSSL_CONF=/dev/null "$node_command" -p 'process.execPath')"
npm_cli="$(/usr/bin/env -i OPENSSL_CONF=/dev/null "$node_binary" -p \
  'require("node:fs").realpathSync(process.argv[1])' "$npm_command")"
if [[ "$npm_cli" != */bin/npm-cli.js ]]; then
  printf '%s\n' 'Put the Node and npm installation on PATH before running test:sandbox.' >&2
  exit 1
fi
npm_root="${npm_cli%/bin/npm-cli.js}"

stage="$(/usr/bin/mktemp -d /private/tmp/shiping-test.XXXXXXXX)"
trap '/bin/rm -rf -- "$stage"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
workspace="$stage/workspace"
checkout="$workspace/checkout"
/bin/mkdir -p "$checkout" "$workspace/bin" "$workspace/home" "$workspace/tmp"
/bin/ln -s "$node_binary" "$workspace/bin/node"
/bin/ln -s "$npm_cli" "$workspace/bin/npm"

cd -- "$source_dir"
git ls-files -z --cached --others --exclude-standard |
  while IFS= read -r -d '' file; do
    case "/$file" in
      */.env*|*/.npmrc) continue ;;
    esac
    if [[ -f "$file" && ! -L "$file" ]]; then
      printf '%s\0' "$file"
    fi
  done |
  /usr/bin/rsync -rpt --from0 --files-from=- ./ "$checkout/"
# APFS clones files where possible and keeps dependency writes off the checkout.
/bin/cp -cRP "$source_dir/node_modules" "$checkout/node_modules"

outside="$stage/outside"
printf '%s\n' 'outside sandbox' > "$outside"
/bin/ln -s "$outside" "$workspace/outside-link"

run_sandboxed() {
  # Keep Node's inherited standard streams off host paths, even with output redirection.
  /usr/bin/env -i \
    PATH="$workspace/bin:/usr/bin:/bin" \
    HOME="$workspace/home" TMPDIR="$workspace/tmp" \
    OPENSSL_CONF=/dev/null npm_config_offline=true npm_config_script_shell=/bin/bash \
    npm_config_userconfig="$workspace/home/.npmrc" npm_config_globalconfig="$workspace/npmrc" \
    /usr/bin/sandbox-exec -f "$source_dir/tests/sandbox.sb" \
    -D "WORKSPACE=$workspace" -D "NODE=$node_binary" -D "NPM_ROOT=$npm_root" "$@" 2>&1 |
    /bin/cat
}

cd -- "$checkout"
SHIPING_HOST_CANARY=outside run_sandboxed "$node_binary" - "$outside" "$workspace/outside-link" <<'JS'
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const [outside, link] = process.argv.slice(2)

const blocked = (error) => error?.code === 'EPERM' || error?.code === 'EACCES'
assert.equal(process.env.SHIPING_HOST_CANARY, undefined)
assert.equal(process.env.API_KEY, undefined)
assert.equal(fs.existsSync('.env'), false)
for (const file of [outside, link]) {
  assert.throws(() => fs.readFileSync(file), blocked)
  assert.throws(() => fs.writeFileSync(file, 'blocked'), blocked)
}
const child = spawnSync(process.execPath, [
  '-e',
  'require("node:assert/strict").throws(() => require("node:fs").readFileSync(process.argv[1]),' +
    ' (error) => error.code === "EPERM" || error.code === "EACCES")',
  outside
], { encoding: 'utf8', timeout: 5000 })
assert.equal(child.status, 0, child.error?.message ?? child.stderr)
fs.writeFileSync(process.env.TMPDIR + '/writable', 'ok')

async function verifyNetwork() {
  await assert.rejects(new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '192.0.2.1', port: 443, timeout: 2000 })
    socket.once('error', reject)
    socket.once('timeout', () => socket.destroy(new Error('Expected a sandbox denial')))
    socket.once('connect', () => {
      socket.destroy()
      resolve()
    })
  }), blocked)

  const server = http.createServer((_request, response) => response.end('loopback'))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const url = 'http://127.0.0.1:' + server.address().port
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) })
    assert.equal(await response.text(), 'loopback')
  } finally {
    server.close()
  }
}

verifyNetwork().then(
  () => console.log('Sandbox checks passed: external files and network blocked, loopback available.'),
  (error) => {
    console.error(error)
    process.exitCode = 1
  }
)
JS

run_sandboxed "$node_binary" "$npm_cli" test </dev/null
run_sandboxed "$node_binary" "$npm_cli" run lint </dev/null
run_sandboxed "$node_binary" "$npm_cli" run build </dev/null
