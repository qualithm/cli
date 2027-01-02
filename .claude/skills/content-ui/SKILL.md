---
name: content-ui
description:
  "Product UI text style: labels, form hints, empty states, errors, destructive confirmations,
  success states, transactional email, and how UI text matches CLI and MCP output. Use when writing
  or reviewing any text a product screen, API error or transactional email shows to a builder."
---

# Content Style: Product UI

Text inside the product: button and link labels, form labels and hints, empty states, error and
validation messages, confirmations, success states, page titles and transactional email. This
specializes the brand voice (the `brand` skill; load it and the `strategy` skill first) for one
content category. Positioning, voice, anti-voice and rhetorical devices are settled there and are
not restated. What follows is how that voice produces UI text specifically. Agent-authoritative once
landed.

## Principles

- **Sentence case everywhere.** Buttons, headings, page titles, `<title>` and SEO titles, tabs, menu
  items and email subjects: "Billing and usage", "Sign in", "Not found". Capitalize only the first
  word and proper nouns.
- **One word per thing, on every surface.** The app, the API, email, the CLI and MCP name an object
  and an action identically. When two words compete, pick one and change the other surface. A
  synonym is a second concept to the reader.
- **US spelling.** All product text uses US English: "color", "canceled", "organization".
- **Literal over clever.** Name the object the builder sees, not the mechanism: "Create token", not
  "Mint token". A technical term comes with the plain statement, never on its own.
- **Low on the scale.** A routine event is a message or a notification, not an alert: "{automation
  name} sent a notification", never "Alert from {automation name}". Keep "alert" for something that
  needs action.
- **The agent is a light mention.** Where UI text names the AI agent, it's something the builder
  works with, never the subject of the sentence.
- **The interface states the default.** Don't ask the builder to choose what the product can choose.
  A setting with a sensible default says what that default does.

## Answer first

Every page, dialog, email and command result reads in one order: how it is, why, what to do. A
reader who stops after the first sentence still knows whether anything needs them.

- **Open with the state, in one sentence that says whether anything needs the reader.** Name the
  thing and say how it is: "Freezer 2 is too warm", "Freezer 2 is connecting normally". Never a
  status label or a count on its own, or a list of parts ("connects with a certificate and a
  token"). A page about one thing states that thing's state; a list states the whole list's.
- **Put the evidence under it.** The reading with its unit, what it's measured against and for how
  long: "−8.1 °C, over your −12 °C limit for 24 minutes".
- **Problems first, under "Needs you"; the rest under "Everything else".** A list with problems goes
  straight from its title to "Needs you", with no sentence between them. When nothing is wrong, one
  sentence there says so: "All 6 devices are working."
- **Every problem carries one next step.** The button says what the reader gets: "See what
  happened", "What to check". A problem they can't fix names who can.
- **Before an action, say what follows from it:** what goes with it, what else uses the thing, what
  keeps working, and whether it can be undone. "Everything works as it does now until 14 January."
- **Say what a person can do, then the role's name:** "See and change things, as a manager".
- **One plain line for each part of the system a page introduces:** "A scope is a group of devices.
  It decides where their data is kept." How it works underneath is a link, not a paragraph.
- **On a page few people need, say so first:** "Most teams never need this."
- **Say what we can't tell or can't do:** "It can't check while the device is offline." Never show
  an old reading as the current one, or claim something works that isn't open yet.
- **Beside a paid way out, show the free one:** "Sending every 10 seconds would keep you inside
  Plus."
- **Only facts the product has.** If it can't know when the freezer started warming, the sentence
  leaves that out.

The same sentence, in the same order, serves the app, the email, the lock screen and the terminal.

| Instead of                   | Write                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------- |
| "Status: Warning · −8.1"     | "Freezer 2 is too warm. −8.1 °C, over your −12 °C limit."                    |
| "Role: Viewer"               | "You can see everything and change nothing, as a viewer."                    |
| "Usage: 540,000 / 1,500,000" | "Well inside your plan. At this pace you'll use 60% of this month's events." |
| "2 credentials"              | "Freezer 2 can't connect. Its only credential expired yesterday."            |

## Names

Each object has one name on every surface. Use these, and add a new object here when it ships. Text
uses these names even where an identifier says otherwise: an API path, an MQTT topic or a tool name
keeps its word until the API next changes it.

- **Scope** groups devices. Never "space".
- **Device** is a connected device only. What a session signs in from is a **browser**.
- **Capability** is what a device declares it can report or do: a **reading**, such as a
  temperature, or a **control**, such as a switch, a level or a choice. Never "telemetry".
- **Command** is one request to set a control, sent to the device.
- **Claim code** is the single-use code a device claims its credential with. Never "enrollment".
- **Credential** is what a device connects with: a token or a certificate. A device's token is a
  credential, never an **API token**, which a member or a script calls the API with.
- **Zone** is where a device connects and its data is kept.
- **Automation** watches for something happening and does something about it. Never "trigger" or
  "action" as objects.
- **Dashboard** shows devices' readings and controls.
- **Activity** is the team's record of what happened. Never "logs".
- **Team**, **member** and **role**: a member is a person on a team; a role (owner, manager, viewer)
  is what a member or token may do, not a page of its own.
- **Invite**, noun and verb: "Invite member", "Pending invites", "Review invite". Never
  "invitation".
- **Delete account**: the action and its outcome. A deleted account can be restored until its data
  is removed for good. Never "close" or "erase".
- **Project** is only the builder's code folder that the CLI deploys. Never the team, the account or
  the product.

## Labels

- **Buttons are verb-first and name the object:** "Create scope", "Revoke token", "Run now". A bare
  "Delete" or "Save" is allowed only inside a section whose heading already names the object.
- **Fixed verbs.** Create (something new), Delete (gone for good), Remove (taken out of a container,
  still exists elsewhere), Revoke (a credential or access stops working), Cancel (stop a pending
  action that hasn't taken effect), Rename, Invite, Leave. Don't use mint, issue, register,
  administrate or provision in a label.
- **A button reports its own outcome:** "Saving…" then "Saved". The label in progress uses the
  ellipsis character (…), never three dots.
- **Links name where they go:** "Return home", "View billing and usage". Never "Click here" or a
  bare "Return".

## Forms

- **Labels are short nouns:** "Name", "Email", "Role". Mark the exception, not the rule: "Label
  (optional)".
- **Placeholders show an example or the choice to make, never the label again.** Selects read
  "Choose a scope…"; free text reads "e.g. production". A placeholder never carries an instruction
  the builder needs after typing.
- **Hints are full sentences with a period**, placed under the field: "Enter DELETE to confirm."
- **Validation is an instruction, not a verdict:** "Name the automation", "Start the name with a
  letter". Never "Invalid name".

## Empty states

- **Title:** "No {things} yet" whenever the builder can create one. Drop "yet" only when they can't:
  "No invoices". A first-run list the builder must fill to get started may invite instead: "Your
  first device goes here".
- **Body:** one sentence saying what the thing is or what happens first, then the action that fills
  it. "An automation watches for something happening and does something about it." A second sentence
  is allowed only to say who doesn't need one. Under "Your first device goes here": "Create it, then
  connect it with the code you're given."
- Use the shared empty-state component, not a bare line of text.

## Errors

- **Say what happened, then what to do next.** "The run could not be started. Try again." If the
  builder can't fix it, say who can: "Ask an owner or manager to set one up."
- **Never show a raw API message.** An API error is a stable code plus a lowercase, developer-facing
  message. The UI maps the code to its own sentence, and falls back to a generic message for a code
  it doesn't know. Status codes, field paths and stack text never reach the screen.
- **The API's own messages follow the code rules** (lowercase, no trailing punctuation, name what
  failed), because the CLI, MCP and SDKs show them verbatim. A message that is wrong for a builder
  in the CLI is wrong in the API.
- **No dead ends.** "Something went wrong" is never complete on its own. Add what the builder can do
  next and a way back.
- **Error alert titles are short past-tense statements:** "Run not started", "Preferences not
  saved". The body is full sentences with periods.

## Destructive actions

- **List what else uses the thing,** by name and linked: "Notify above −12 °C will have one freezer
  left to watch."
- **Friction scales with what is lost.** Losing data or other people's access (deleting an account,
  team, scope or device): a warning that names what goes with it, plus typing DELETE. Losing a
  single credential or membership (revoke a token, remove a member, leave a team), or configuration
  the builder can rebuild (delete an automation or a dashboard): one confirmation that names the
  effect. Reversible actions need none.
- **Name the consequence, not the feeling:** "Deleting this team removes its scopes, devices and
  data." Then "This cannot be undone." once. Never "Please note".
- **The button repeats the verb of the heading:** a "Revoke session" section ends in "Revoke", never
  "Delete".

## Success

- **Prefer the control's own state** ("Saved", "Copied") to a separate message.
- **A standalone success message is a plain statement:** "Your subscription is active." No
  exclamation marks, no thanks, no "Successfully".
- **Shown-once secrets say so plainly:** "Copy this token now. It won't be shown again."

## Transactional email

- **Subject:** a sentence-case statement about the reader's account, no brackets or tags: "Verify
  your email", "Your plan will be downgraded soon", "{automation name} sent a notification".
- **One CTA, verb-first, landing on a page that exists:** "Review invite". Don't link to a surface
  the product doesn't have.
- **The heading says what happened,** in the same words as the subject: "Freezer 2 is too warm". The
  body adds the evidence, never a second introduction.
- **Greeting:** "Hi {name}," when a name is known, otherwise no greeting.
- **Status line for a failure, a warning or a security notice**, below the heading: the first block
  after the greeting is the state's icon and a bold label naming it: "Payment failed", "Events
  throttled". Security mail says "Security notice", what changed and when, and the fix if the reader
  didn't make the change. Information and receipts carry no status line.
- **Billing actions open the named team's page, with the app's own label:** "Manage payment details"
  opens that team's Plan page, never a generic or vendor page.
- **Once per fact:** each email is sent once for the business fact it reports (one failed payment,
  one deleted team), however often the code that notices it runs.
- **Story fixtures use production's subject and copy.** A fixture that disagrees with what ships is
  a bug.

## UI, CLI and MCP

The same action reads the same on every surface (brand: human and agent surfaces never diverge).

- **Same nouns and verbs.** If the UI says "claim code", the CLI and MCP say "claim code". An
  object's name doesn't change by surface.
- **Form follows the surface; words don't.** The UI button "Revoke token", the CLI's
  `api token abc123 revoked` and the MCP tool "Revoke an API token." share the verb and the noun.
- **Acronyms are uppercase in prose and labels:** "API token", never "api token". Lowercase is only
  for literal identifiers: commands, flags, codes.
