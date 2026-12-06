# Glossary

Domain terms used in code, issues and ADRs. Use them exactly as written here.

## Copy Findings

What one copy found that the emails need: the Problem, when the copy failed; the website as the copy read it, for the Schedule changes email; and the Duplicate events, when the schedule has any. The update job hands it to the send-email job inside the hand-over, as a typed value named `CopyFindings`.

It names what the copy found, not who reads it.

_Avoid_: mail inputs, mail files, the `files` map.

## Website Record

The website's events exactly as one copy read them, kept as JSON text (`WebsiteRecord`). Only the send-email job parses it, to work out Schedule changes; the mailer only keeps it, as the website at the last Schedule changes email.

_Avoid_: website.json, the feed.
