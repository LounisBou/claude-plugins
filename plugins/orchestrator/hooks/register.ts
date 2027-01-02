// hooks/register.ts
// Entry point of the hooks module: mounts the domains. Each domain lands in
// its own task; the gauge arrived first, the guards second, the store third,
// the commands fourth, the naming fifth, the short commands' sync sixth, the declared wait seventh, the to-do tool, then the ask and settle tools;
// the round's wake, the pane's tool and the window's state at the start ride with the supervision.
// The gauge stays before the supervision: a chain answers in registration order, and the store's row
// reads the figure through the gauge's own module memory — mounted after it,
// the row would carry one measure behind.
import { register as registerAudit } from './audit.ts'
import { register as registerResting } from './resting.ts'
import { register as registerMemWatch } from './mem-watch-tick.ts'
import { register as registerDeckBeat } from './deck-beat.ts'
import { register as registerPaneAsked } from './pane-asked.ts'
import { register as registerRedTests } from './red-tests.ts'
import { register as registerDelivered } from './delivered.ts'
import { register as registerGauge } from './gauge.ts'
import { register as registerGuards } from './guards.ts'
import { register as registerSuccessionQuiet } from './succession-quiet.ts'
import { endIfBackground, warnOfTwin, register as registerBackground } from './background.ts'
import { register as registerAgentsScreen } from './agents-screen.ts'
import { register as registerWait } from './wait.ts'
import { register as registerWaitDeadline } from './wait-deadline.ts'
import { register as registerProse } from './prose.ts'
import { register as registerTurns } from './turns.ts'
import { register as registerUnattended } from './unattended.ts'
import { register as registerLedger } from './ledger.ts'
import { register as registerGateRecheck } from './gate-recheck.ts'
import { register as registerResume } from './resume.ts'
import { register as registerSupervision, registerWake, registerRetries, registerPaneTool, registerStartState } from './supervision.ts'
import { registerCoordinatorRecord } from './coordinator-record.ts'
import { register as registerPermissionWait } from './permission-wait.ts'
import { register as registerTodo, registerSurface as registerTodoSurface } from './todo.ts'
import { register as registerQuestion, registerSettle } from './question.ts'
import { register as registerOpQuestion, registerSteps as registerOpQuestionSteps } from './op-question.ts'
import { register as registerReview } from './review.ts'
import { register as registerLensIds } from './lens-ids.ts'
import { register as registerCommands, registerEnd as registerCommandsEnd, registerStatusSkill } from './commands.ts'
import { register as registerNaming } from './naming.ts'
import { register as registerShortCommands } from './short-commands.ts'
import { register as registerTerminal } from './terminal.ts'
import { register as registerCompaction } from './compaction.ts'
import { register as registerRemoteControl } from './remote-control.ts'
import { register as registerBackgroundWatch } from './background-watch.ts'
import { register as registerMachineFull } from './machine-full.ts'
import { register as registerMachineQueue } from './machine-queue.ts'
import { register as registerMachineRoom, type Agents } from './machine-room.ts'
import { logLine } from './module-io.ts'
import type { Host, On, OnStream } from './host.ts'

// Every noun of the host a domain below calls.
type Mod = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'ui' | 'tool' | 'command' | 'prompt' | 'clock' | 'settings' | 'state'>

export function register(on: On<Mod>): void {
  // The scaffold's own passthrough, now under the every-handler law the
  // domains below already carry: the net names what the bare handler cannot
  // catch itself, the start is let through, and the state dir says why. A
  // background session ends here, before anything else starts (background.ts).
  on('session.start', async ($, e, next) => { await endIfBackground($); await warnOfTwin($); return next(e) })
    .catch(async ($, e, next) => {
      await logLine($, 'register', `unhandled (${next.error?.kind ?? 'failure'}): ${next.error?.message ?? 'the hook did not finish'}`)
      return next(e)
    })
  // First: the audit trail reads what every later handler answered, after it decided.
  registerAudit(on)
  // Ahead of every hook that answers a call without its tool (the guards, the module's own tools): a dialog's call ends here whatever answers it.
  registerPermissionWait(on)
  // Ahead of the question's tool, which answers `ask` itself: the words of a question asked are read as it returns.
  registerRedTests(on)
  registerGauge(on)
  // Before the guards and the supervision: the turn's end reads the declared wait it hands on.
  registerWait(on)
  registerGuards(on)
  // Behind the guards: their hook on a successor's spawn reads this refusal.
  registerSuccessionQuiet(on)
  registerBackground(on)
  registerAgentsScreen(on)
  // Ahead of the supervision: its turn end sends the row and writes the deck, which carry the pull requests this turn end publishes.
  registerUnattended(on)
  // Ahead of it too: the deck it writes at a turn's end says the session rests, and what it answered.
  registerTurns(on)
  registerSupervision(on)
  // Behind the supervision: it reads the wait the turn's end just wrote.
  registerWaitDeadline(on)
  registerProse(on)
  registerWake(on)
  // Beside the round's wake: a resumed coordinator re-registers its record before any reader of it runs at this start.
  registerCoordinatorRecord(on)
  registerRetries(on)
  registerPaneTool(on)
  registerStartState(on)
  registerTodo(on)
  registerTodoSurface(on)
  registerQuestion(on)
  registerSettle(on)
  registerOpQuestion(on)
  // The host's `on` takes a streaming event's hook too (an async generator); the tests' `on` holds none.
  registerOpQuestionSteps(on as unknown as OnStream<Mod>)
  registerReview(on)
  registerLensIds(on)
  registerCommands(on)
  registerCommandsEnd(on)
  registerStatusSkill(on)
  registerResting(on)
  registerMemWatch(on)
  registerDeckBeat(on)
  registerPaneAsked(on)
  registerDelivered(on)
  registerNaming(on)
  registerShortCommands(on)
  registerTerminal(on)
  registerCompaction(on)
  registerRemoteControl(on)
  registerLedger(on)
  registerGateRecheck(on)
  registerResume(on)
  registerBackgroundWatch(on)
  registerMachineFull(on)
  registerMachineRoom(on as unknown as On<Mod & Agents>)
  // Last, so the nearest to the tool: a command another hook refuses never waits for the machine.
  registerMachineQueue(on)
}
