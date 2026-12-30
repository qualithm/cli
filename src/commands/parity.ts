/**
 * The tools with no command, each with why: all of them suit another program, not a person at a
 * terminal. A test fails when a tool has neither a command nor a reason here.
 */
export const AGENT_ONLY: Readonly<Record<string, string>> = {
  trigger_automation:
    "takes only the trigger secret, for a program with no sign-in; a person runs automation start",
  add_team_member:
    "accepts an invite by its id, which the person invited never sees; they run invite accept",
  get_shared_dashboard: "reads a share link's token; a person opens the link in a browser",
  get_shared_dashboard_values: "reads a share link's token; a person opens the link in a browser",
  get_shared_dashboard_telemetry:
    "reads a share link's token; a person opens the link in a browser",
  get_shared_dashboard_automations:
    "reads a share link's token; a person opens the link in a browser",
  stream_shared_dashboard_events: "reads a share link's token; a person opens the link in a browser"
}
