// hooks/tests/machine-queue.test.ts
// What a command line asks of the machine, and the wait of the calls that ask: in turn, before the command runs, told
// to the agent when it was long. The queue itself (hooks/machine-queue.sh) runs for real in tests/run-tests.sh.
import { expect, test } from 'claude-code/testing'
import { coresOf, demandOf, demandsAfar, mayGoOn, register, waitedText, type Demand } from '../machine-queue.ts'
import { register as registerAll } from '../register.ts'
import { capture, hookOf, hooksOn, hostOf } from '../../core/capture.ts'
import type { Host, Noun } from '../../core/host.ts'

type World = Host<Noun>

const ASKS: Record<Demand, string[]> = {
  light: [
    'git status && git commit -qm "fix: a push"', 'cd /a && grep -rn "pytest" src | head -5', 'gh pr checks 12 -R acme/thing', 'sleep 30; ls',
    "python3 - <<'E'\nprint(open('a').read())\nE", 'python3 -c "print(1)"', 'command -v vitest', 'echo "npx vitest run"', 'rtk git diff', 'docker ps',
    "cat > test_a.py <<'E'\nimport pytest\nE", 'show() { git log -1; }; show', 'for f in a b; do cat $f; done', 'ssh box "npm test"',
    'find . -name a.ts -exec grep -l vitest {} +', 'git rebase main', 'source .venv/bin/activate', '. ./env.sh', "trap 'rm -f a' EXIT", 'tmux send-keys -t x "look at the tests" Enter',
  ],
  // A script, a hook or a program nobody listed may start anything.
  other: ['git push -u origin work', 'sh scripts/heavy.sh --class test me make lint', './play.sh 3', 'python3 tools/campaign.py', 'some-tool --all',
    "python3 - <<'E'\nimport subprocess\nsubprocess.run(['x'])\nE", 'npm ci', 'echo {1..2000}', 'source play.sh'],
  targeted: ['npx vitest run src/a.test.ts', 'pytest tests/core/test_a.py::test_b -q', '.venv/bin/python -m pytest -k name', 'npx tsc --noEmit', 'npm run build:app',
    'bash -c "npx eslint src"', 'timeout 600 npx playwright test e2e/a.spec.ts', 'docker compose up -d', 'cd web && npm exec vitest run src/b.test.tsx', 'make app'],
  whole: ['npm exec vitest run', 'npm test', 'npm run -s check', 'make check', '.venv/bin/python -m pytest tests/core tests/acquire -n 2 -q', 'vendor/bin/pest', 'bun test',
    'bash plugins/a/tests/run-tests.sh', 'npm run typecheck && npm test', 'sh -c "cd web; npx vitest run"', 'CI=1 npx playwright test',
    'find . -name a.spec.ts -exec npx vitest run {} \\;', 'git rebase -x "npm test" main', 'git bisect run npm test', 'trap "npm test" EXIT', 'tmux new-session -d "make check"'],
}

test('a command line asks what the greatest of its commands asks, whatever starts it', () => {
  for (const [demand, lines] of Object.entries(ASKS)) for (const line of lines) expect(`${demandOf(line)}: ${line}`).toBe(`${demand}: ${line}`)
})

let now = 0
// A machine whose queue gives `answers` in turn, each after `seconds`.
function world(answers: (string | Error)[], seconds = 0) {
  const ran: string[][] = []
  const logs: string[] = []
  now = 1_800_000_000_000
  const $ = hostOf({
    plugin: { root: '/plugin' }, env: { get: async () => undefined }, session: { id: async () => 's-1' },
    process: {
      run: async (argv: readonly string[]) => {
        if (!String(argv[0]).endsWith('/machine-queue.sh')) { logs.push(String(argv[3])); return { exitCode: 0, stdout: '', stderr: '' } }
        ran.push([...argv])
        now += seconds * 1000
        const answer = answers.shift() ?? 'start'
        if (answer instanceof Error) throw answer
        return { exitCode: 0, stdout: `${answer}\n`, stderr: '' }
      },
    },
  })
  return { $, ran, logs }
}

const hook = hookOf(capture<World>(on => register(on, () => now)), 'tool.call', { tool: ['Bash', 'Monitor'] })

async function call(w: ReturnType<typeof world>, command: string, answer: unknown = { result: 'ran' }) {
  const e = { tool: 'Bash', command }
  let given: unknown
  const out = await hook.handler(w.$, e as never, (async (it: unknown) => { given = it; return answer }) as never)
  return { out, untouched: given === e }
}

test('a check, a script, an installation, a wait and a push may go on in the background; a program nobody knows may not', () => {
  for (const line of ['.venv/bin/python -m pytest -q tests', 'sh scripts/e2e.sh one', 'python tools/shots.py 390', 'uv sync -q', 'npm run stamp', 'until [ -f done ]; do sleep 5; done', 'git push origin main', 'cd app && npx vitest run | tail -3', 'bash -c "pytest tests"']) {
    expect([line, mayGoOn(line)]).toEqual([line, true])
  }
  for (const line of ['importer run', '.venv/bin/importer run --all | tail', 'python -m importer run', 'uv run importer run', 'bash -c "importer run"', 'pytest tests && importer run', 'ssh far "importer run"']) {
    expect([line, mayGoOn(line)]).toEqual([line, false])
  }
})

test('a run started over ssh is read with the machine it runs on, whatever names it', () => {
  const read = (line: string) => [...demandsAfar(line)].map(([host, demand]) => `${host} ${demand}`).join(', ')
  expect(read('ssh -o ConnectTimeout=5 -p 22 box "cd a && npm test"')).toBe('box whole')
  expect(read('ssh me@box npx vitest run a.test.ts')).toBe('me@box targeted')
  expect(read("ssh box 'bash -s' <<'E'\nmake check\nE")).toBe('box whole')
  expect(read("ssh box <<'E'\nnpm test\nE")).toBe('box whole')
  expect(read('bash -c "ssh box npm test"')).toBe('box whole')
  expect(read('H=box; ssh $H npm test')).toBe('box whole')
  expect(read('for h in one two; do ssh "$h" ./play.sh; done')).toBe('one other, two other')
  expect(read("ssh box 'sh -s' < play.sh")).toBe('box other')
  expect(read('ssh box < play.sh')).toBe('box other')
  expect(read('ssh box "uptime; git status"; git push')).toBe('')
})

// What a listed machine's queue answers over ssh.
async function afar(command: string, answers: string[], exitCode = 0) {
  const asked: { argv: readonly string[]; stdin: string }[] = []
  const logs: string[] = []
  now = 1_800_000_000_000
  const $ = hostOf({
    plugin: { root: '/plugin' }, env: { get: async () => undefined }, session: { id: async () => 's-1' },
    fs: { read: async (path: string) => (path.endsWith('/remote-machines.json') ? '{"version":1,"machines":{"Far-Box":"me@box"}}' : path === '/plugin/hooks/machine-queue.sh' ? 'the script' : Promise.reject(new Error('none'))) },
    process: {
      run: async (argv: readonly string[], options?: { stdin?: string }) => {
        if (argv[0] !== '/usr/bin/ssh') { logs.push(argv.join(' ')); return { exitCode: 0, stdout: 'start\n', stderr: '' } }
        asked.push({ argv, stdin: String(options?.stdin) })
        now += 30_000
        return { exitCode, stdout: `${answers.shift() ?? 'start'}\n`, stderr: '' }
      },
    },
  })
  const out = await hook.handler($, { tool: 'Bash', command } as never, (async () => ({ result: 'ran' })) as never)
  return { asked, logs, out }
}

test('a run started over ssh waits its turn in the queue of the machine it runs on', async () => {
  const whole = await afar('ssh -o ProxyCommand=x box npm test', ['wait', 'start'])
  expect(whole.asked.map(each => each.argv.at(-2))).toEqual(['me@box', 'me@box'])
  expect(whole.asked[0]?.argv.join(' ')).not.toContain('ProxyCommand')
  expect(whole.asked[0]?.stdin).toBe("set -- 1800000000 1 2 540 'whole s-1 session'\nthe script")
  expect(whole.out).toEqual({ result: 'ran', context: [waitedText(60, 'whole')] })
  const look = await afar('ssh me@far-box.local ./look.sh', ['start'])
  expect(look.asked[0]?.stdin).toBe("set -- 1800000000 0 1 540 'other s-1 session'\nMACHINE_QUEUE_OVERDUE=60\nthe script")
  expect((await afar('ssh elsewhere npm test', [])).asked).toEqual([])
  const down = await afar('ssh box npm test', [], 255)
  expect([down.asked.length, down.logs.some(line => line.includes('box not asked: ssh exit 255'))]).toEqual([1, true])
})

test('a light command never asks; any other asks once and runs as it was written', async () => {
  const light = world([])
  expect(await call(light, 'git status')).toEqual({ out: { result: 'ran' }, untouched: true })
  expect(light.ran).toEqual([])
  const whole = world(['start'])
  expect(await call(whole, 'npm test')).toEqual({ out: { result: 'ran' }, untouched: true })
  expect(whole.ran).toEqual([['/plugin/hooks/machine-queue.sh', '1800000000', '1', '2', '540', 'whole s-1 session']])
  const script = world(['start'])
  await call(script, './play.sh')
  expect(script.ran[0]?.slice(2, 4)).toEqual(['0', '1'])
})

test('a demand still waiting asks again in its place, and a long wait is told to the agent and the log', async () => {
  const w = world(['wait', 'start'], 540)
  const { out } = await call(w, 'npm test', { result: 'ran', context: ['before'] })
  expect(w.ran.map(argv => argv[1])).toEqual(['1800000000', '1800000000'])
  expect(out).toEqual({ result: 'ran', context: ['before', waitedText(1080, 'whole')] })
  expect(w.logs.length).toBe(1)
  expect(w.logs[0]).toContain('whole waited 1080 s, s-1 session')
  expect(w.logs[0]).not.toContain('npm')
})

test('a queue that fails, or never answers « start », holds nobody', async () => {
  const broken = world([new Error('no such file')])
  expect((await call(broken, 'npm test')).out).toEqual({ result: 'ran' })
  const endless = world(['wait', 'wait', 'wait', 'wait'], 540)
  expect((await call(endless, 'npm test')).untouched).toBe(true)
  expect(endless.ran.length).toBe(3)
})

test('a refused call is given back as it is, and only a whole suite is told what goes first', async () => {
  const w = world(['start'], 60)
  expect((await call(w, 'npm test', { deny: 'no' })).out).toEqual({ deny: 'no' })
  expect(waitedText(30, 'whole')).toContain("the pull request's CI")
  expect(waitedText(30, 'targeted')).not.toContain('CI')
  expect([coresOf('other'), coresOf('targeted'), coresOf('whole')]).toEqual([1, 2, 2])
})

test('a session puts itself below the screen as it starts, so all it starts is', async () => {
  const ran: (readonly string[])[] = []
  const $ = hostOf({ process: { run: async (argv: readonly string[]) => { ran.push(argv); return { exitCode: 0, stdout: '10\n', stderr: '' } } } })
  await hookOf(capture<World>(on => register(on)), 'session.start', {}).handler($, {} as never, (async () => undefined) as never)
  expect(ran.length).toBe(1)
  expect([ran[0]?.at(-1), ran[0]?.join(' ').includes('renice')]).toEqual(['10', true])
})

test('the module mounts the queue after every other hook of the tool, so a refused command never waits', () => {
  const last = hooksOn(capture<World>(registerAll), 'tool.call').at(-1)
  expect(last?.matcher?.['tool']).toEqual(['Bash', 'Monitor'])
})
