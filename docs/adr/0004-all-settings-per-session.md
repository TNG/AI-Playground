---
status: accepted
supersedes: ADR-0001
---

# Every preset's settings are per Session

ADR-0001 gave only the Agent preset Session Settings, because the other presets' sessions were short-lived and preset-driven. Now that one Session spans presets, a preset's settings follow the Session for every preset: the first time a preset runs in a Session it copies its Default Settings, and returning to that preset later in the same Session restores what the Session last used (Image Gen → Agent → Image Gen keeps the seed). Save as default and Reset to default exist for every preset. Restore factory defaults sits beside them and returns the Default Settings to their factory values — reachable while a Session holds the preset, and the open Session's copy takes them too; its harness choice, workspace folder and consents survive. ADR-0001's repair rules carry over unchanged: settings that came from the defaults are repaired silently, a Session's own unusable settings block sending until the user fixes them. Machine-level settings — backend install, device, developer toggles — and the TTS voice stay global; speech engine and voice settings are edited in App Settings → Speech (the session tabs keep only the Session's device picks).

The preset the Session's prompt bar last sat on is Session state too: it is recorded beside the bags under a reserved key of the `settings` record, a new Session created from the Session starts on it (falling back to Assistant where it is unknown or gated), and reopening prefers it over the preset of the Session's last turn. The picked Agent travels with it — a saved Agent is not a preset but the Session's `pickedAgentId`, so a new Session created from the Session starts with the same Agent picked, and a gone one degrades as on reopen: the prompt bar shows Assistant.
