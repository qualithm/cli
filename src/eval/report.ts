/** One step of the eval: what an agent did, whether it worked, and how long it took. */
export type Step = {
  name: string
  ok: boolean
  durationMs: number
  detail?: string
}

/** A place the agent had to supply information no surface gave it. */
export type Friction = {
  step: string
  missing: string
}

/** The eval's outcome, written as JSON and rendered for the run summary. */
export type Report = {
  ok: boolean
  startedAt: string
  steps: Step[]
  friction: Friction[]
}

/** The step that reads the device's reading back, so telemetry has arrived once it passes. */
export const TELEMETRY_STEP = "verify_telemetry"
/** The step name of a friction entry for something the eval made and couldn't delete. */
export const CLEANUP_STEP = "cleanup"

/** The three numbers one run is judged by. */
export type Measures = {
  /** From the first call until the reading was read back; undefined when it never was. */
  firstTelemetryMs: number | undefined
  failedSteps: number
  /** Times a reply left out something the next step needed, so a person would have to step in. */
  humanDecisions: number
}

/**
 * @param report - the report
 * @returns the run's measures
 */
export function measure(report: Report): Measures {
  const arrived = report.steps.findIndex((step) => step.name === TELEMETRY_STEP && step.ok)
  return {
    firstTelemetryMs:
      arrived === -1
        ? undefined
        : report.steps.slice(0, arrived + 1).reduce((total, step) => total + step.durationMs, 0),
    failedSteps: report.steps.filter((step) => !step.ok).length,
    humanDecisions: report.friction.filter((entry) => entry.step !== CLEANUP_STEP).length
  }
}

/**
 * Renders a report for a person: a pass/fail line, the measures, each step, then the friction log.
 *
 * @param report - the report
 * @returns the text, one line per step and friction entry
 */
export function renderReport(report: Report): string {
  const { firstTelemetryMs, failedSteps, humanDecisions } = measure(report)
  const lines = [
    `agent-eval ${report.ok ? "PASS" : "FAIL"} (${report.startedAt})`,
    "",
    `- Time to first telemetry: ${firstTelemetryMs === undefined ? "not reached" : `${(firstTelemetryMs / 1000).toFixed(1)} s`}`,
    `- Failed steps: ${String(failedSteps)}`,
    `- Human decisions: ${String(humanDecisions)}`,
    "",
    "Steps:"
  ]
  for (const step of report.steps) {
    const detail = step.detail === undefined || step.detail === "" ? "" : `: ${step.detail}`
    lines.push(
      `- [${step.ok ? "ok" : "FAIL"}] ${step.name} (${String(step.durationMs)}ms)${detail}`
    )
  }
  lines.push(
    "",
    "Friction log (steps the agent had to supply information the surfaces did not provide):"
  )
  if (report.friction.length === 0) {
    lines.push("- none")
  }
  for (const entry of report.friction) {
    lines.push(`- ${entry.step}: ${entry.missing}`)
  }
  return `${lines.join("\n")}\n`
}
