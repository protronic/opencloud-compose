# AI assistant with Mistral: operation and maintenance

Mistral is the one AI service for the work on documents in OpenCloud: in the
typst-editor and in Euro Office. This page is for the people who run the
server. The guide for the users is [ANLEITUNG.md](ANLEITUNG.md) (German).

## Target picture

One door, two applications, two keys.

- **One door.** Every request to Mistral goes through the container
  `mistral-services` (`config/mistral-services/server.mjs`), in Mistral's
  format. It lets only the released endpoints through, sets model, tools and
  reasoning effort itself, adds the key of Mistral and has nothing stored at
  Mistral where that can be avoided.
- **Two applications.** The typst-editor calls from the browser through the
  OpenCloud proxy (`/llm/mistral/` on the OpenCloud domain, logged-in users
  only). The AI plugin of Euro Office calls `/ai-proxy` of the Euro Office
  server, which calls `mistral-services` in the Docker network.
- **Keys.** The key of Mistral (`LLM_MISTRAL_API_KEY`) is known to
  `mistral-services` only. Each application has its own key towards
  `mistral-services`: `LLM_GATEWAY_KEY` (filled in by the OpenCloud proxy for
  the typst-editor) and `LLM_EURO_OFFICE_KEY` (filled in by Euro Office). No
  key reaches a browser.

The skills (`config/skills/`, see [its README](../config/skills/README.md))
carry the know-how for recurring tasks and are handed out by
`mistral-services`.

## Services of `mistral-services`

What the door offers, below `/llm/mistral/`, and to whom:

| Service | Endpoint | typst-editor | Euro Office |
|---|---|---|---|
| `chat`: requests to the model | `POST /v1/chat/completions` | yes | yes, with the tools `web_search` and `load_skill` of the server |
| `ocr`: document service | `POST /v1/ocr` | yes | yes |
| `web_search`: Mistral's web search | `POST /v1/conversations` | yes | no |
| `web_images`: images the research names | `POST /v1/web_image` | yes | no |
| `skills` | `GET /v1/skills`, `GET /v1/skills/<name>` | yes | through `load_skill` |
| `search`: the search of this server | `POST /v1/search` | yes | through `web_search` |
| `images`: image generation | `POST /v1/images/generations` | no | yes ("Text to Image") |

`GET /v1/services` tells a caller which of them are offered to it.

**Image generation.** Mistral has no endpoint for images. `mistral-services`
takes the request of the AI plugin (OpenAI's format: `prompt`, `width`,
`height`) and starts a conversation of `LLM_MISTRAL_IMAGE_MODEL` (default
`mistral-large-latest`) with Mistral's built-in tool `image_generation`
(`store: false`). The tool leaves the image as a file at Mistral;
`mistral-services` downloads it, deletes the file at once and answers with the
image as Base64. Should Mistral name an address of the image instead, it is
fetched only from `https` addresses on `mistral.ai` (or the address of
`LLM_MISTRAL_API_BASE`). One image per request; the description may have
4000 characters. The counter `mistral_services_images_total` counts the images.

**Errors in Euro Office.** `/ai-proxy` of Euro Office hands every answer on
with status 200, and the plugin only shows an error that comes in the field
`error`. So every error answer for Euro Office carries `error: {message,
code}` with a German text: refusals of `mistral-services` (limit, service
switched off, a request that is not valid) and errors of Mistral (with
Mistral's message, at most 500 characters). An answer that is already
streaming ends with an event that has `error` and the same message as the
last piece of text: the plugin checks only the first JSON object of what one
read of the stream brings for `error`, so the message appears either as an
error or at the end of the answer. A request without a valid key gets the
field as well, since it may come from Euro Office. The answers to the
typst-editor are unchanged.

## Modules

Each module is one entry in `COMPOSE_FILE` (`.env`), in this order:

| Entry | What it adds | Needs |
|---|---|---|
| `ai/mistral-services.yml` | the container `mistral-services` and the route `/llm/mistral/` in the OpenCloud proxy | `LLM_GATEWAY_KEY`, `LLM_MISTRAL_API_KEY` |
| `ai/websearch.yml` | the search of this server (container `searxng`); with it the model may search the web for requests of Euro Office | `ai/mistral-services.yml` before it, `SEARXNG_SECRET` |
| `ai/euro-office.yml` | the AI plugin of Euro Office and its settings (`aiSettings`) | `weboffice/euro-office.yml` and `ai/mistral-services.yml` before it, `LLM_EURO_OFFICE_KEY` |

Example with all three:

```sh
COMPOSE_FILE=docker-compose.yml:yjs/yjs.yml:weboffice/euro-office.yml:traefik/opencloud.yml:traefik/euro-office.yml:ai/mistral-services.yml:ai/websearch.yml:ai/euro-office.yml
```

All variables are described in `.env.example` (sections "Mistral Services
Settings", "Web Search Settings" and "Euro Office AI Plugin Settings"). The
typst-editor additionally needs `aiUrl: /llm` in its entry of `apps.yaml` on
the server.

## After a `git pull`

`docker compose up -d` does not notice a change of a mounted file. Restart the
container that reads it:

| Changed | Run |
|---|---|
| `config/mistral-services/server.mjs` | `docker compose restart mistral-services` |
| `config/skills/` | `docker compose restart mistral-services` |
| `config/searxng/settings.yml` | `docker compose restart searxng` |
| a variable in `.env`, a compose file | `docker compose up -d` |

The deployment pipeline (push to `main`) builds and copies the web extensions
and restarts OpenCloud; it does not restart `mistral-services`.

Check the start lines with `docker compose logs mistral-services`: they name
the services offered, the skills loaded (a faulty skill is skipped with
`skill "…" skipped: …`), the applications the door is open to and the limit of
`LLM_MISTRAL_RPM`. They contain no keys.

## Switching off

Each application is switched off by emptying its key in `.env`, followed by
`docker compose up -d`:

| Empty | Effect |
|---|---|
| `LLM_EURO_OFFICE_KEY` | `mistral-services` refuses every request of Euro Office. The AI tab stays visible; to remove it, take `ai/euro-office.yml` out of `COMPOSE_FILE`. |
| `LLM_GATEWAY_KEY` | `mistral-services` refuses every request that comes through the OpenCloud proxy, so the typst-editor has no assistant. To remove its button as well, take `aiUrl` out of `apps.yaml`. |
| `LLM_MISTRAL_API_KEY` | nothing that needs Mistral is offered, for both applications. |

Single services have their own switches: `LLM_MISTRAL_OCR_MODEL=` (set empty)
for the document service, `LLM_MISTRAL_WEB_SEARCH=false` for Mistral's web
search in the typst-editor, `LLM_EURO_OFFICE_WEB_SEARCH=false` and
`LLM_EURO_OFFICE_SKILLS=false` for search and skills in Euro Office, and
`LLM_EURO_OFFICE_IMAGES=false` for image generation in Euro Office. With
image generation off, "Text to Image" stays in the menu of the plugin; it
shows "Die Bilderzeugung ist auf diesem Server ausgeschaltet." instead of an
image.

## EU endpoint

`LLM_MISTRAL_API_BASE` sets the address of Mistral's API for all requests of
`mistral-services`. Empty (default) means `https://api.mistral.ai`; as long as
it is empty nothing changes. Whether the regional endpoint is used is a
decision of task 3.4 of the plan; until it is recorded there, the default
stays.

What Mistral's documentation says about the regional endpoint ("Regional
inference", <https://docs.mistral.ai/llms/inference/regional-inference/llms.txt>,
read on 8 Dec 2026):

- The address for the EU is `https://api.eu.mistral.ai` (data centers in EU
  and EFTA countries). For the default address Mistral commits to no location
  of the processing.
- It is billed at 1.1 times the list price.
- The same API key is used in the examples.
- Not every model is available in every region: check the models of
  `LLM_MISTRAL_MODELS`, `LLM_EURO_OFFICE_MODEL`, `LLM_MISTRAL_SEARCH_MODEL` and
  `LLM_MISTRAL_OCR_MODEL` against `GET /v1/models` of the regional address
  before the change.
- Stateful features (Agents, Batch, Files) are not available, and function
  calling is the only tool. Mistral's web search, which the typst-editor uses
  through the Conversations API ("Recherchieren"), therefore does not work
  there: set `LLM_MISTRAL_WEB_SEARCH=false` together with the address. The
  same holds for image generation in Euro Office (Conversations API, tool
  `image_generation`, Files API): set `LLM_EURO_OFFICE_IMAGES=false` as well.
  The search of this server and the skills in Euro Office use function
  calling and are not affected.
- The page does not name the document service (`/v1/ocr`). Whether "Text
  auslesen" and the OCR of Euro Office work there has to be tried.
- Account, keys, billing and usage statistics are not made regional by it.
- Where a request is processed and whether its content is kept are separate
  settings (see "Data at Mistral").

To change it: set `LLM_MISTRAL_API_BASE` (and `LLM_MISTRAL_WEB_SEARCH=false`,
`LLM_EURO_OFFICE_IMAGES=false`) in `.env`, run `docker compose up -d`, then repeat the acceptance of the
typst-editor (one request per model, "Text auslesen") and of Euro Office (list
below). To go back, empty the variable and run `docker compose up -d`.

## Data at Mistral

Settings of the Mistral account (task 3.1 of the plan), not of this
repository: training with our data switched off, a spending limit, and zero
data retention (ZDR), which has to be requested from Mistral's support.

According to Mistral's documentation ("Zero data retention",
<https://docs.mistral.ai/llms/admin/monitor-comply/zero-data-retention/llms.txt>,
read on 8 Dec 2026) ZDR covers `/v1/chat/completions` and `/v1/ocr`, but not
the Conversations API, so not Mistral's web search of the typst-editor
(`mistral-services` sends `store: false` with it). Models Mistral marks as
Labs or Public Preview are excluded. Open: whether this applies to the models
of other makers Mistral hosts (GLM, DeepSeek); the page does not say.

Image generation in Euro Office is outside ZDR as well: it uses the
Conversations API, and the image is a file in Mistral's Files API. According
to Mistral's documentation the images are made by a third-party provider (not
named), which gets the description and marks the images itself; files are
kept 30 days unless they are deleted earlier. `mistral-services` deletes the
file right after the download. If that fails, the log says
`image file <id> not deleted at Mistral`; delete it in the Mistral console or
let it expire. A request the user gives up while the image is being made can
leave a file whose id `mistral-services` never learns; it expires the same
way. Switch image generation off with `LLM_EURO_OFFICE_IMAGES=false` where
this is not acceptable.

## Limits, counters and costs

`LLM_MISTRAL_RPM` limits the requests of each application in a minute.
`mistral-services` counts requests, tokens, pages of the document service,
searches and generated images, without contents, users or search terms, and hands the counters out
under `http://mistral-services:8080/metrics` in the Docker network. The
metrics, the entry for Prometheus and the formulas for the costs of a month
are in `.env.example` at `LLM_MISTRAL_RPM`. The spending limit in the Mistral
account stays the hard stop for the costs.

## Updates of the images

Renovate proposes updates for the images of the modules: `node`
(`mistral-services`), `python` (helper container `euro-office-ai-plugin`),
`searxng/searxng` and `ghcr.io/euro-office/documentserver`. Patch updates are
merged automatically, as for every image (see `AGENTS.md`). After a merge the
server gets them with `git pull`, `docker compose pull` and
`docker compose up -d`.

- **`node`:** `server.mjs` uses only what Node itself brings. Before merging a
  minor or major update run the tests (see "Tests").
- **`searxng/searxng`:** after an update, check a search (Euro Office: a
  question that needs current information) and the log of `searxng`.
- **`ghcr.io/euro-office/documentserver`:** never merged automatically
  (`automerge: false` in `renovate.json`). The AI plugin is not part of the
  image and has no releases, so plugin and image can drift apart. The module
  also relies on two paths of the image: `sdkjs-plugins/` below
  `/var/www/euro-office/documentserver/` and the configuration file
  `/etc/euro-office/documentserver/local-production-linux.json`. After every
  update of this image, run the acceptance below on the server before the
  users work with it.

Renovate does not watch the commit of the plugin; it is raised by hand.

## Acceptance of Euro Office

The list of task 1.5 of the plan. Run it after every update of the image of
Euro Office and after raising the plugin.

- [ ] The AI tab appears in a text document, a spreadsheet and a presentation.
- [ ] Answers arrive continuously (streaming).
- [ ] Chat, summarization, translation, text analysis, vision and OCR work.
      Vision and OCR start from the context menu of an image that is selected
      in the document; the chat takes no images.
- [ ] The browser holds no key: in the network view the requests go to
      `/ai-proxy` only, nothing to `onlyoffice.github.io` and nothing directly
      to Mistral.
- [ ] The settings button of the plugin is gone.
- [ ] After `docker compose restart euro-office` everything is still there.
- [ ] The typst-editor works as before.
- [ ] With `ai/websearch.yml`: a question that needs current information is
      answered with sources.
- [ ] Image generation: select a short description in a text document, then
      in the context menu "AI" → "Bild" → "Text zu Bild" ("Image" → "Text to
      Image"). The image is inserted, the settings dialog of the plugin does
      not open. `docker compose logs mistral-services` shows
      `POST /llm/mistral/v1/images/generations 200` and no
      `not deleted at Mistral`.
- [ ] Errors are shown: empty `LLM_MISTRAL_API_KEY` in `.env`, run
      `docker compose up -d`, then ask the chat something and run "Text zu
      Bild". The plugin shows a message ("… ist auf diesem Server
      ausgeschaltet.") instead of an empty answer. Put the key back and run
      `docker compose up -d` again.

## Raising the AI plugin

The plugin comes from one commit of <https://github.com/Euro-Office/plugins>,
pinned in `ai/euro-office.yml` together with the SHA-256 of its archive. It
is AGPL-3.0-only: it is downloaded and mounted unchanged, never copied into
this repository.

1. Pick the new commit (full hash) and compute the checksum of its archive:

   ```sh
   curl -sL https://github.com/Euro-Office/plugins/archive/<commit>.tar.gz | sha256sum
   ```

2. Try it on the server first. Set both values in `.env`:

   ```sh
   EURO_OFFICE_AI_PLUGIN_REF=<commit>
   EURO_OFFICE_AI_PLUGIN_SHA256=<checksum>
   ```

3. Fill the volumes again and let Euro Office read them:

   ```sh
   docker compose up -d
   docker compose restart euro-office
   ```

   The helper container `euro-office-ai-plugin` runs once: it downloads the
   archive, checks the checksum, packs the plugin and replaces the content of
   the two volumes. `docker compose logs euro-office-ai-plugin` ends with
   `ai-plugin: wrote Euro-Office/plugins@<commit> …`. With a wrong checksum
   it stops before anything is unpacked and the volumes keep the old plugin;
   `docker compose up -d` then reports the failed container, and the log
   names the checksum the archive has.

4. Run the acceptance above.

5. Passed: enter commit and checksum as the new defaults in
   `ai/euro-office.yml` (`PLUGIN_REF`, `PLUGIN_SHA256`) with a pull request,
   and after the merge remove the two lines from `.env` again. Failed: put
   the old values back (or remove the lines) and repeat step 3.

The format of the settings (`aiSettings`, version 3) belongs to the plugin. If
a new commit changes it, the config `euro-office-ai` in `ai/euro-office.yml`
has to follow in the same pull request.

## Open: pull request at the plugin upstream

Not done yet: make the buttons of the welcome screen of the AI plugin
configurable at <https://github.com/Euro-Office/plugins>, so that the skills
for Euro Office can be shown there.

### Why and what stands in the way

- **Why:** the skills for Euro Office work, but no user sees them: the model
  loads them itself (see [Skills, "Euro Office"](../config/skills/README.md#euro-office)).
  The welcome screen is the place to show them.
- **Plugin:** its nine buttons ("Blog post", …) are the fixed list
  `WELCOME_BUTTONS` in `sdkjs-plugins/content/ai/.dev/sidebar/src/App.tsx`,
  pairs of label and the start of a sentence that a click puts into the input
  field, compiled into `sidebar/sidebar.js`. No setting supplies them
  (checked at the pinned commit `6161737` and at `b5cf493` of 2026-12-08).
- **Server:** a plugin change alone is not enough. Euro Office hands the
  plugin only five fields of `aiSettings`: `version`, `actions`, `providers`,
  `customProviders` and `models` (`getPluginSettings` in
  `DocService/sources/ai/aiProxyHandler.js` of
  <https://github.com/Euro-Office/server>). A new field such as
  `aiSettings.welcomeButtons` never reaches the browser.
- **Sidebar:** the chat is a window of its own. It gets nothing of the
  settings directly; the background plugin (`scripts/engine/chatWindow.js`)
  sends it events after `onWindowReady`, like `onVoiceInputSupport`.

### Rules of the upstream

From `CONTRIBUTING.md` and `AI_POLICY.md` of
<https://github.com/Euro-Office/.github> and the contribution guidelines of
DocumentServer:

- A larger change starts with an issue (problem, proposal, approach), before any
  pull request.
- An agent opens issues and pull requests only when a person told it to,
  after that person reviewed the text. The person is the author and answers
  the review.
- Every commit carries `Signed-off-by` (DCO, only on the explicit word of the
  person) and `Assisted-by: ClaudeCode:<model>`; the pull request says how AI
  was used.
- A new feature is tested by a person on a live Euro Office before the pull
  request.
- One pull request does one thing. The built `sidebar/` is committed with the
  sources (`npm run build`, CI runs `npm run check`).

### Steps

1. **Issue at Euro-Office/plugins:** the skills (or any site specific
   prompts) cannot be shown on the welcome screen. Proposal: an optional list
   in the server settings, the fixed list as the default. Ask the
   maintainers which of the two ways below they want.
   - **A, two pull requests (preferred):** Euro-Office/server passes an
     optional `aiSettings.welcomeButtons` (list of `{label, prompt}`) in
     `getPluginSettings`; Euro-Office/plugins reads it. Clean, but the server
     part is only usable with a new image of Euro Office.
   - **B, one pull request:** the list travels inside `actions.Chat`, which the
     server already hands on unchanged. Usable with the plugin commit alone,
     but it puts something into `actions` that is not an action.
2. **Pull request at Euro-Office/plugins** (from a fork, branch from
   `main`):
   - `chatWindow.js`: after `onWindowReady` send the list from the server
     settings as a new event `onWelcomeButtons`; without a valid list send
     nothing.
   - Sidebar (`chat.ts`, `App.tsx`): show the received list instead of
     `WELCOME_BUTTONS`, else the fixed list as before. Labels and prompts from
     the server are shown as they are (no `tr`), they are written in the
     language of the site.
   - Check the list: at most a few entries, strings only, length limited.
   - Tests in `src/chat.test.tsx`, protocol table in `.dev/sidebar/README.md`,
     `npm run build`, commit sources and `sidebar/`.
   - For way A additionally the small pull request at Euro-Office/server.
3. **Test on our server before the pull request:** `ai-plugin.sh` only
   downloads from Euro-Office/plugins. Add `EURO_OFFICE_AI_PLUGIN_REPO`
   (default `Euro-Office/plugins`) so the commit of the fork can be set in
   `.env` like a raised plugin (see above). Way A cannot be tested here until
   the server part is in an image.
4. **After the merge upstream**, in this repository:
   - Raise the plugin (see above).
   - Fill the list in the config `euro-office-ai` in `ai/euro-office.yml`,
     one entry per skill for Euro Office, for example label "Prüfanweisung"
     and prompt "Schreibe eine Prüfanweisung für "; the model loads the skill
     itself.
   - Still to decide: written by hand in `ai/euro-office.yml`, or a label in
     the `SKILL.md` (`metadata: title`) and the list built from the skills;
     and whether the nine buttons stay (then they are part of the list).

Until then the plugin stays unchanged. This repository does not patch it
while packing: the patch would hang on minified code and the plugin is
AGPL-3.0-only.

## Tests

```sh
node --test config/mistral-services/
```

The tests start `server.mjs` against mocks of Mistral and SearXNG and load
`config/skills`; they fail when a skill is skipped. They need Node and no
network. They do not replace the acceptance at the real service.

```sh
docker compose --env-file .env.example -f docker-compose.yml -f weboffice/euro-office.yml \
  -f ai/mistral-services.yml -f ai/websearch.yml -f ai/euro-office.yml config -q
```

checks the compose files.
