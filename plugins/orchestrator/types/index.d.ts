// The values the orchestrator hooks module keeps for the length of a session, as the host
// holds them: they outlive a reload of the module, which starts its own variables over.

// The supervision pane was opened in this session, by /supervision or the tool. No
// reader is left: whether a role's pane is open is kept in the state directory (`pane-open-<name>`),
// not in the session's state. Kept declared for the value an earlier release left in a session.
export type PaneOpened = boolean

// What a launched session's last stop listed still running, null when none is known (hooks/resting.ts): what its own
// rest is read on, across a reload.
export type RestInFlight = readonly string[] | null

// The commands left in the background, as the watch over their silence follows them (hooks/background-watch.ts): `agent`
// is the subagent that started one, empty for the session; `about` its description, sent
// where its command line is not; `wait` the seconds a
// command that only waits may last, 0 for any other, and `at` its start; `told` counts who was told, the session then the coordinator.
export type BackgroundRun = { id: string; path: string; command: string; about: string; agent: string; wait: number; at: number; told: 0 | 1 | 2 }

declare module 'claude-code' {
  interface PluginState {
    orchestrator: { paneOpened: PaneOpened; restInFlight: RestInFlight; backgroundRuns: readonly BackgroundRun[] }
  }
}
