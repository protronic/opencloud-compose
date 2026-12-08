# Skills

A skill carries the know-how for a recurring task: the conventions of a kind of
document, a rule for converting files, a house style. Skills are kept here, in
the repository, and handed out by the container `mistral-services`
(`ai/mistral-services.yml`), which mounts this folder read-only. Applications
such as the typst-editor show the list and put the text of the chosen skill
into their request to the model.

## Format

The open format "Agent Skills" (<https://agentskills.io>): one folder per skill
with a file `SKILL.md`.

```
config/skills/
  arbeitsanweisung/
    SKILL.md
```

```markdown
---
name: arbeitsanweisung
description: Gepflogenheiten einer Arbeitsanweisung für die Fertigung. Passt, wenn …
---

Das Dokument ist eine Arbeitsanweisung für die Fertigung. …
```

- The head stands between two lines `---` at the very top of the file.
- `name` and `description` are required, each on one line. A value may stand
  in quotes; multi-line values (`>`, `|`) are not read. Other fields of the
  format (`license`, `metadata`, …) are allowed and ignored.
- `description` says what the skill holds and when it fits, in at most 1024
  characters. It is what users see in the list and what a model chooses by.
- Below the head follow the instructions, as they go to the model. They are
  written in German, like the documents they are for.

## Names

- `name` equals the name of the folder.
- Only lowercase letters, digits and hyphens (`a-z`, `0-9`, `-`), at most 64
  characters, no hyphen at the start or the end and no two in a row. Umlauts
  are written out: `pruefanweisung`.
- Skills that belong together share a prefix: `dateien-…` are the rules for
  files that go along with a request.

## Changes

Skills change through pull requests, also those of the AI coding agent; a
person reviews and merges. On the server a change takes effect after

```sh
git pull
docker compose restart mistral-services
```

The service reads the skills once at start. A faulty skill (no head, a name
that differs from the folder, no description, no instructions) is skipped with
a line in the log (`docker compose logs mistral-services`, `skill "…" skipped:
…`); the others are offered. The tests load this folder and fail when a skill
is skipped: `node --test config/mistral-services/`.

## Interface

Under the prefix of the service (`/llm/mistral` on the OpenCloud domain), for
the applications that present their key; in the browser that is every
logged-in user.

| Request | Answer |
|---|---|
| `GET /v1/skills` | `{"skills": [{"name": "…", "description": "…"}, …]}`, sorted by name |
| `GET /v1/skills/<name>` | `{"name": "…", "description": "…", "text": "…"}`; `text` is `SKILL.md` without the head |
| `GET /v1/services` | `services` contains `"skills"` when at least one skill is loaded |

An unknown name gives 404, and so does every name that is not a valid one
(`..`, `/`, uppercase). Without a loaded skill both endpoints give 404. Errors
have the shape of the other endpoints:
`{"object": "error", "message": "…", "type": "mistral_services_error", "code": 404}`.

## Files next to SKILL.md

The format allows templates and examples next to `SKILL.md`. Whether and how
they are handed out is still open; for now only `SKILL.md` is handed out. Do
not refer to such files in the instructions until that is decided.

## The first skills

They are the fixed texts of the assistant in the typst-editor
(`assistant.ts` in `web-app-typst`, "Dokumentart" and "Umgang mit den
Dateien"), word for word:

| Skill | In the editor |
|---|---|
| `arbeitsanweisung` | Dokumentart "Arbeitsanweisung" |
| `montageanleitung` | Dokumentart "Montageanleitung" |
| `pruefanweisung` | Dokumentart "Prüfanweisung" |
| `elektronik-dokumentation` | Dokumentart "Elektronik-Dokumentation" |
| `bedienungsanleitung` | Dokumentart "Bedienungsanleitung" |
| `praesentation` | Dokumentart "Präsentation" |
| `dateien-formatierung-erhalten` | Umgang mit den Dateien "Formatierung erhalten" |
| `dateien-verbessern` | Umgang mit den Dateien "Verbessern" |
| `dateien-nur-text` | Umgang mit den Dateien "Nur Text" |
