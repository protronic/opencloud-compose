# Skills

A skill carries the know-how for a recurring task: the conventions of a kind of
document, a rule for converting files, a house style. Skills are kept here, in
the repository, and handed out by the container `mistral-services`
(`ai/mistral-services.yml`), which mounts this folder read-only. Applications
such as the typst-editor show the list and put the text of the chosen skill
into their request to the model. In Euro Office the model chooses: it gets
the catalog with every request and loads the skill that fits (see
"Euro Office" below).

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
metadata:
  applications: typst-editor euro-office
---

Das Dokument ist eine Arbeitsanweisung für die Fertigung. …
```

- The head stands between two lines `---` at the very top of the file.
- `name` and `description` are required, each on one line. A value may stand
  in quotes; multi-line values (`>`, `|`) are not read. Other fields of the
  format (`license`, other entries of `metadata`, …) are allowed and ignored.
- `description` says what the skill holds and when it fits, in at most 1024
  characters. It is what users see in the list and what a model chooses by
  (see "Descriptions" below).
- `applications` below `metadata:` (indented, on one line) is optional: the
  applications the skill is for, `typst-editor` and `euro-office`, separated
  by blanks or commas. Without it the skill is for all of them. A name that
  is no application is a fault, and the skill is skipped.
- Below the head follow the instructions, as they go to the model. They are
  written in German, like the documents they are for.

## Applications

Some skills only make sense in one application: `praesentation` names the
building blocks of a Typst template, the `dateien-…` skills are rules for the
files the typst-editor sends along. Offered in Euro Office, they would mislead
the model. So each skill says in its head where it belongs:

```yaml
metadata:
  applications: typst-editor
```

- For now the entry decides what Euro Office gets: only skills that name
  `euro-office`, or that have no entry, are in its catalog and can be loaded
  there. The endpoints below still hand out every skill; the typst-editor
  shows the whole list.
- The entry stands in the skill and not in `.env`, because whether a skill
  fits an application is a property of its text: it is reviewed in the same
  pull request, is the same on every server and cannot be forgotten when a
  skill is added. `metadata` is the field the format provides for entries of
  one's own, so other tools that read the format still accept the files.
- Give every new skill the entry, also when it is for both applications: then
  the choice was made on purpose.

## Descriptions

In Euro Office nobody picks the skill: the model reads the catalog, one line
per skill with name and description, and decides by the description alone
whether to load one. So write it for that reader:

- First sentence: what the skill holds ("Gepflogenheiten einer Prüfanweisung
  mit Protokoll."). Second sentence: when it fits, beginning with "Passt, wenn
  …" and naming what the user would ask for or what the document is, in the
  words users use ("Prüfanweisung", "Protokoll", "Sollwerte").
- Say what sets it apart from its neighbours. Two skills whose descriptions
  fit the same task make the choice a guess.
- Keep it under 300 characters. The catalog cuts longer ones off (with "…"),
  and the part that says when the skill fits is usually at the end.
- No instructions in the description: they belong below the head and are only
  read once the skill is loaded.
- The catalog holds at most 20 skills, the first by name; the log of the
  service says when some are left out
  (`skills for euro-office: … (only the first 20 are in the catalog)`). Before
  that happens, merge skills or release fewer for Euro Office.

## Euro Office

The AI plugin of Euro Office knows nothing of skills. `mistral-services` adds
them to its requests to the model (`/v1/chat/completions`):

- The system message gets a short paragraph at its end (or becomes it): what
  skills are, the instruction to load a fitting one before starting, and the
  catalog.
- The model gets a tool `load_skill` (parameter `name`). The service runs it
  itself, like `web_search`: it hands the text of the skill to the model and
  asks again, so the plugin gets one answer. An unknown name, or a skill that
  is not for Euro Office, gives the model a short error and it goes on
  without. At most 3 skills are loaded in one request, within the rounds of
  `LLM_TOOL_ROUNDS`.
- The log has one line per load, without the name and the text:
  `tool load_skill ok 0ms euro-office`. At start it names the skills in the
  catalog: `mistral-services: skills for euro-office: …`.
- `LLM_EURO_OFFICE_SKILLS=false` in `.env` switches this off. Without a skill
  for Euro Office nothing is added either. Requests of the typst-editor are
  never changed: there the user picks the skill.

The plugin does not show the skills. Showing them on its welcome screen needs
a change of the plugin: see "Open: pull request at the plugin upstream" in
[`ai/README.md`](../../ai/README.md#open-pull-request-at-the-plugin-upstream).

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
…`); the others are offered. An unknown application in `metadata` is such a
fault too. The tests load this folder and fail when a skill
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
