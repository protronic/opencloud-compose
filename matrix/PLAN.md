# Matrix chat in OpenCloud: plan

Status and plan for the chat integration that starts with the modules in this directory.
The modules are adjusted to the decisions below (step 0, tested), and the web extension with
steps 1, 1b and 2 is built in here; its acceptance by a person is open. This file is updated as
the work proceeds.

## Goal

A Matrix chat for the users of an OpenCloud installation. They sign in with their OpenCloud
account (Keycloak, realm `openCloud`), and the chat is part of OpenCloud: it knows spaces and
files and uses the OpenCloud dialogs.

## Decisions

- **Homeserver:** Tuwunel. Users sign in through OpenID Connect with an own Keycloak client
  (`tuwunel`). The Matrix account is `@<username>:<server name>`.
- **No iframe embedding.** Inside an iframe the chat knows neither files nor spaces and cannot
  use the OpenCloud dialogs. The integration is an own web extension.
- **The built-in OIDC server of Tuwunel stays enabled** (`TUWUNEL_WELL_KNOWN` set). The extension
  signs in through a popup, and Element X and the other clients that need the next-generation
  login keep working.
- **Element Web stays the full client**, opened in a tab of its own. The extension does not
  rebuild Element.
- **Rooms are not encrypted.**
- **The members of a space room follow the members of the OpenCloud space.** OpenCloud leads.
  The extension aligns the room when a member opens the chat of the space; there is no service
  of its own.
- **Users are found by name.** Inside OpenCloud the extension searches with the user search of
  OpenCloud, like the sharing dialog. The user search of Tuwunel lists every account of the
  server (`TUWUNEL_DIRECTORY__USERS__SHOW_ALL_LOCAL=true`), so Element finds them by name too.
- **Optional AI agents:** [MindRoom](https://github.com/mindroom-ai/mindroom) adds Claude and
  Mistral as Matrix users through `matrix/mindroom.yml`. The module is built; acceptance on the
  demo stack is pending (step 5).

## Result of the first demo test (2026-12-17)

Run locally with `.env.demo-server.example`, its Matrix `COMPOSE_FILE` line, a private CA and
OpenCloud 9.3.0.

| Item | Result |
|---|---|
| Image tags | Tuwunel v2.1.1, Element Web v1.12.37 and Keycloak 26.8.2 exist |
| Containers | All nine services run |
| Init job `keycloak-matrix-client` | Waits for the realm, creates the client `tuwunel`, exits with 0 |
| Tuwunel variables | Take effect: Keycloak as SSO provider, `.well-known`, `APPROVED_REDIRECT_HOSTS` |
| `APPROVED_REDIRECT_HOSTS` without port | Fine, Tuwunel compares the host name only |
| Sign-in | Keycloak signs the OpenCloud user in without a login page |
| Chat in an iframe | Blocked with the modules as they were, see below |

**The iframe finding:** with `TUWUNEL_WELL_KNOWN` set, Tuwunel runs its built-in OIDC server and
Element Web uses the next-generation login (MSC2965). Its last page, `/_tuwunel/oidc/_complete`,
always sends `frame-ancestors 'none'`, so a browser does not show it in a frame. Without the OIDC
server Element falls back to the legacy SSO flow, which ends in a plain redirect and works in a
frame, but then Element X cannot sign in. Hence the decisions above.

## Steps

### Step 0: adjust the modules (done)

- [x] The "Chat" menu entry opens Element in a new tab (`target: external` in
      `config/opencloud/apps.matrix-demo.yaml`).
- [x] `config/opencloud/csp.yaml`: remove the `frame-src` entries for the chat and the
      homeserver, add `connect-src` for the homeserver (needed by the extension from step 1).
- [x] Disable encryption on the server: `TUWUNEL_ENCRYPTION__ALLOW=false` in `matrix/tuwunel.yml`.
- [x] Adjust the README section "With Matrix Chat" and `.env.example`.
- [x] `docker compose config -q` for the affected combinations, then repeat the demo test.

Result of the repeated demo test (2026-12-17), with the OIDC server of Tuwunel enabled:

| Item | Result |
|---|---|
| "Chat" menu entry | Opens Element in a new tab, OpenCloud stays open, no frame, no CSP message |
| Sign-in | Neither a login page nor an approval page: Element, Tuwunel, Keycloak, `/_tuwunel/oidc/_complete`, Element |
| CSP header of OpenCloud | `connect-src` lists the homeserver, `frame-src` lists neither chat nor homeserver |
| Encryption on the server | A room requested with `m.room.encryption` is created without it. Enabling it later and sending an encrypted message are refused (403 `M_FORBIDDEN`), unencrypted messages arrive |
| Encryption in Element Web | A direct message and a room from the dialog end up unencrypted. Element still shows its switch (on by default, without effect) and a notice that the room is not encrypted |

### Step 1: web extension `web-app-matrix-chat`

An own repository, added here as a submodule in `web-app-submodules/`, built by
`build-web-extensions.sh` and listed in `OC_WEB_APPS`. Built like the other extensions (Vue,
extension-sdk), with matrix-js-sdk.

- **Sign-in:** a popup to the OIDC server of Tuwunel (authorization code with PKCE). The
  Keycloak session of OpenCloud already exists, so it closes without any input.
- **"Chat" menu entry:** room list, timeline, composer and an unread counter. A link
  "Open in Element" covers threads, calls and settings.
- **Configuration** in `apps.yaml`: the URLs of the homeserver and of Element Web.

Built in here, to be accepted on the demo stack (protronic/web-app-matrix-chat#8):

- [x] Submodule `web-app-submodules/web-app-matrix-chat`, entry `matrix-chat` in
      `build-web-extensions.sh` and in `OC_WEB_APPS` of `.env.demo-server.example`.
- [x] `matrix-chat` configuration in `config/opencloud/apps.matrix-demo.yaml`. The
      `external-sites` entry for Element Web is named "Element" now.
- [x] `OC_DOMAIN` in `TUWUNEL_AUTHENTICATION__OIDC__APPROVED_REDIRECT_HOSTS`.
- [ ] Acceptance on the demo stack, see the README of the extension.

### Step 1b: direct messages, users found by name

Starting a conversation with another OpenCloud user from the chat inside OpenCloud
(protronic/web-app-matrix-chat#9).

- [x] Element: the user search of Tuwunel lists every account of the server
      (`TUWUNEL_DIRECTORY__USERS__SHOW_ALL_LOCAL=true` in `matrix/tuwunel.yml`). Without it a
      search finds only users who share a room with the searcher.
- [x] Extension: "New conversation" with a search by name through the user search of
      OpenCloud, the one of the sharing dialog. It also finds users without a Matrix account.
- [x] Extension: the Matrix address is `@<user name in lower case>:<server name>`. An existing
      direct room with that user is opened, otherwise a direct room is created with an
      invitation. A user name that is no valid local part gets a notice instead.
- [x] Extension: only hits of the OpenCloud search are invited, never free text.
- [ ] Acceptance on the demo stack by a person, together with step 1.

Checked on the demo stack (2026-12-18):

| Item | Result |
|---|---|
| User search of Tuwunel, default | A user who shares no room with anybody finds nobody |
| User search of Tuwunel, `show_all_local` | Finds every existing account by user name and display name. An account exists after the first sign-in to the chat |
| User search of OpenCloud (`GET /graph/v1.0/users?$search="..."`) | A normal user gets display name and user name of every match, from three characters on, also for users without a Matrix account |
| Invitation for an account that does not exist yet | Accepted by Tuwunel. The user saw it after the first sign-in to the chat |
| Invitation for a name that does not exist at all | Accepted by Tuwunel too, hence the item about search hits above |
| "New conversation" of the extension | The search shows the hits of the OpenCloud search without the own user, from the minimum length of the capabilities on. A hit opens the direct room, a second time the same one |
| User name `Ada.Lovelace` without an account | Invited as `@ada.lovelace:<server name>`, the conversation says that the user has not opened the chat yet. At the first sign-in Tuwunel created exactly that account, and the invitation was there as a direct message |

### Step 2: space rooms in the sidebar

A "Chat" tab in the sidebar of a project space, its folders and files, with the room of the
space (protronic/web-app-matrix-chat#12). Everything happens in the extension with the rights
of the signed-in user, like "New conversation". The service `matrix-space-sync` planned here
before is dropped.

- [x] The tab shows the room with the alias `#oc-space-<UUID of the space>:<server name>`.
- [x] Without a room, a member with "Can manage" sets the chat up with a button. The extension
      creates the room, named like the space, and invites all members of the space, members of
      groups included. "Can manage" becomes moderator, every member may write.
- [x] An invited member joins by opening the tab.
- [x] Opening the tab aligns the room: missing members are invited. For a moderator it also
      removes who left the space and takes over a new name of the space.
- [ ] Acceptance on the demo stack by a person, together with step 1.

Limits: who leaves the space stays in the room until a moderator opens the tab. The creator of
the room has the highest level in room version 12 and cannot be removed by others. The room of a
disabled or deleted space stays.

Checked on the demo stack (2026-12-18):

| Item | Result |
|---|---|
| Members of a space | Every member, also with "Can view", reads the permissions of the space, the members of a group and the user names with the own token. A user who is no member gets 404 |
| Tab | Shown for the space, a folder and a file in it, not in the personal space |
| Setting up | A member with "Can edit" sees a notice, a member with "Can manage" the button. The room was there after 4 seconds, with invitations for all members and the member of a group |
| Joining | Members with "Can edit" and "Can view" and the group member were in the room after opening the tab and could write |
| Aligning | A new member of the space was invited when another member opened the tab. A removed member left the room and a new name arrived when the creator opened the tab |

Checked for the earlier service experiment, not used by the current modules: an app token
(`auth-app`, `PROXY_ENABLE_APP_AUTH`) reads all project spaces through the Graph API where a password
does not work with Keycloak, and Tuwunel takes an application service from environment variables
(`TUWUNEL_APPSERVICE__<ID>__...`).

### Step 3: files

Files of OpenCloud are shared in the chat as a reference and are not uploaded to the chat server
(protronic/web-app-matrix-chat#13). The file and its permissions stay in OpenCloud; sharing in
the chat creates no share and no link.

- [x] File action "Share in chat" in the context menu of a file or a folder. In a project space
      the room of the space is preselected.
- [x] Attachments in the composer through the OpenCloud file picker instead of an upload to the
      chat, in the "Chat" view and in the tab of the sidebar.
- [x] A reference is a plain text message with the name and the permanent link
      (`<OpenCloud>/f/<id>`), so every client shows it as text with a link. The extension adds
      the field `io.github.protronic.opencloud.file` (id, name, kind) and shows a file card that
      opens the file in OpenCloud in a new tab. A bare permanent link of the own OpenCloud
      becomes a card too, links to other addresses do not.
- [x] The card shows the current name of the file. A member of the room without access to the
      file sees the name from the message and a notice.
- [ ] Acceptance on the demo stack by a person, together with step 1.

Limits: who reads a reference needs access to the file in OpenCloud, the chat grants none. One
message carries one file, several attachments become several messages.

Checked on the demo stack (2026-12-19):

| Item | Result |
|---|---|
| Sharing | "Share in chat" for a file and a folder, also under "Shared with me". The reference carries the id of the original and the owner opens the file from the card. No new share and no link on the file |
| Lookup | `GET graph/v1.0/drives/{driveId}/items/{itemId}` answers 200 with the name for members and for a file shared with the user, and 404 without access or for an unknown id. The same path under `v1beta1` only serves the share jail and answers 400 |
| Card | New name after renaming the file, notice without access, card for a bare link, no card for a foreign address or for `http://` |
| Attaching | The file picker opens in an iframe of the same origin; the CSP of the demo allows it (`frame-src 'self'`). It starts in the personal space, in the tab in the space |
| Tab | With a long history the tab fills the visible height of the sidebar, only the history scrolls and the composer stays visible |

Not checked: the context menu in the trash and in public links, the dialog without any room and
the view in Element Web (identity check, see the open questions).

### Step 4: notifications and finish

Who works in OpenCloud without the chat open notices new messages and invitations
(protronic/web-app-matrix-chat#22). Everything runs in the browser with the session of the user;
there is no service and no change to the homeserver.

- [x] A chat symbol with a counter in the top bar of OpenCloud, in every area, as soon as there
      is a chat session. It counts what the homeserver counts as notifications plus the open
      invitations. A click opens the chat, with exactly one unread room that room.
- [x] The counts come from plain `/sync` requests in the background, without loading the Matrix
      SDK. While the chat is open the running client delivers them.
- [x] Browser notifications, off by default, switched on by the user in the "Chat" view: for a
      new message and a new invitation when the room is not open in the foreground, with room,
      sender and the beginning of the text, without sound, once for several tabs.
- [x] `notifications: false` in `apps.yaml` turns off the counter, the background requests and
      the notifications.
- [x] The build ships `THIRD-PARTY-LICENSES.txt`, `pnpm run release:zip` packs the extension.
- [x] German and English texts, README of the extension, README section "With Matrix Chat".
- [ ] Acceptance on the demo stack by a person, together with step 1.

Limits: notifications only while OpenCloud is open in a browser tab, no push with the browser
closed. The notification bell of OpenCloud is not used, it would need a service on the server.

Checked on the demo stack (2026-12-19):

| Item | Result |
|---|---|
| Tuwunel | The first `/sync` answer carries all rooms with counts and the open invitations with room name and inviter. A new message wakes the waiting request at once, `notification_count` comes without `highlight_count`. An own message and a read receipt set the counts of the room to 0. Presence events arrive despite the filter and wake the request |
| Counter | Rises with messages and invitations, matches the room list, falls after reading, also after a read receipt from another client. Outside the chat the SDK is not loaded; a quiet minute had 4 `/sync` requests |
| Failures | Homeserver unreachable: growing gaps, the counter keeps its value and recovers. Expired token: one request to the token endpoint, no 401. Session removed elsewhere: one 401, one renewal, then no requests and no symbol. No requests after signing out of the chat or of OpenCloud |
| Notifications | With a recorded Notification API: none with the switch off, one for a message with the room not in the foreground, for a file reference "Datei: <name>", for an invitation; none for own messages; one for two tabs; a click opens the room. A refused permission shows a hint |
| Option | `notifications: false`: no symbol, no switch, no background requests, the chat works |

Not checked: real notifications of Chrome and Firefox on screen, Element Web as the second
client, muted rooms and own push rules.

### Step 5: agents (built, demo test pending)

Claude and Mistral as Matrix users through [MindRoom](https://github.com/mindroom-ai/mindroom), in
the module `matrix/mindroom.yml`. All settings are made through `.env`; Tuwunel remains the
homeserver.

A manual preliminary test on the demo stack (2026-12-20) connected MindRoom v2026.12.575 to
Tuwunel v2.1.1 as an application service. An agent answered in Element and in the OpenCloud chat.

| Item | Result |
|---|---|
| Resources | Image 7.2 GB unpacked; about 390 MB RAM while idle |
| Accounts | `@mindroom_<agent>`, `@mindroom_router` and `@mindroom_user` were created |
| Room and space | A managed room and a space named "MindRoom" were created |
| Default memory | `mem0` requested `api.openai.com` with every message |
| Configuration | Changes took effect without a restart in the manual setup |
| Startup warnings | Two harmless `nio` warnings ("Error validating RoomResolveAliasResponse") |

Decisions:

- [x] Use the official Tuwunel image, not the `mindroom-tuwunel` fork.
- [x] Register the application service from configuration: `TUWUNEL_APPSERVICE_DIR` plus a
      registration file as a Compose config, with `url: null`,
      `sender_localpart: mindroom-appservice` and the exclusive namespace
      `^@mindroom_.*:<server name>$`.
- [x] Dots in the server name are not escaped in the regex because Compose cannot escape them.
      Tuwunel v2.1.1 additionally checks that the user belongs to its own server name
      (`src/service/appservice/registration_info.rs`).
- [x] Set `TUWUNEL_DIRECTORY__USERS__SHOW_APPSERVICE=true` so that the agents appear in user search.
- [x] Use an own network `mindroom-net`; do not publish the dashboard.
- [x] Provide MindRoom's `config.yaml` as an inline Compose config, mounted read-only, with values
      from `.env`.
- [x] Use `${ANTHROPIC_API_KEY}` and `${MISTRAL_API_KEY}` for the respective models. MindRoom
      resolves them from the environment at runtime, so the Mistral key is never used as
      `OPENAI_API_KEY`.
- [x] Configure Mistral with `provider: openai`, `api: chat_completions` and
      `base_url: https://api.mistral.ai/openai/v1`; `models.default` is Claude.
- [x] Set `memory: none` and disable tools (`tools: []`, `include_default_tools: false`,
      `defaults.tools: []`), voice, calls, knowledge graph and desktop pairing.
- [x] Use `thread_mode: room` and `reply_mode: mentions`.
- [x] Renovate: no automerge and a weekly time window.

The module is built; the demo test is pending. Checked during the build:

- [x] `docker compose config -q`.
- [x] `mindroom config validate` in the pinned image (v2026.12.576): "Configuration is valid".
- [x] Tuwunel v2.1.1 loads the registration (`Appservices (1): mindroom`) in a short start without
      ports or volumes.

Checked after the build (2026-12-20) in a throwaway Compose project of its own, with Tuwunel
v2.1.1 and MindRoom v2026.12.576 from the module, without ports and with dummy API keys:

- [x] Both containers start together without a restart; the agent and service accounts log in,
      the room `#assistants` and the space are created, and both agents join the room.
- [x] A fresh named volume is writable for UID 1000.
- [x] The rendered `config.yaml` holds the `${...}` references, not the keys.
- [x] At startup the only requests to third parties are three avatar downloads from
      `raw.githubusercontent.com`.
- [x] Found on the demo stack: a second network on the Tuwunel container makes Traefik pick either
      address, and the homeserver then answers with 504 from time to time. The module therefore
      sets `traefik.docker.network` on `tuwunel`, like `traefik/opencloud.yml` does for OpenCloud.

Demo test (2026-12-20, module enabled on the demo stack, placeholder API keys, checked with
Playwright through the OpenCloud chat):

- [x] Tuwunel v2.1.1 loads the registration from `appservice_dir`; the homeserver stays reachable
      through Traefik with the container on two networks.
- [x] The accounts and the room `#assistants` are created; the invited users get an invitation.
- [x] Nobody answers without being addressed.
- [x] `@claude` and `@mistral` each reach only their own agent. With the placeholder keys the
      agents answer with the authentication error of their provider.
- [x] The only requests to third parties are the avatar downloads and the model calls to
      `api.anthropic.com` and `api.mistral.ai/openai/v1/chat/completions`; none to `api.openai.com`.
- [x] An allowed user invites an agent to another room; it joins within a second and answers a
      member there.
- [x] The user search finds the agent accounts.
- [x] A fresh volume is writable for UID 1000 (throwaway project, see above).
- [ ] `@claude` and `@mistral` answer with real API keys, in Element and in the OpenCloud chat.
- [x] Mistral works through the OpenAI-compatible endpoint (public preview): real answers in the
      OpenCloud chat with the model name shown (demo test 2026-12-20). Claude is still open: the demo
      had no valid Anthropic API key.

Found in the demo test and changed in the module:

- The models had no `display_name`, so chat clients could not show which model answered, and no
  `context_window`, so MindRoom could not compact long conversations. Both are set now; the
  context windows are variables.
- A value that only changes the generated `config.yaml` does not make `docker compose up -d`
  recreate the container; the README names the command.

Open points:

- Avatar downloads from `raw.githubusercontent.com` cannot be disabled in this version; local
  avatars may be an option.
- Dashboard changes are not possible with the read-only configuration.

### Step 6: official OpenCloud read/write tools through MCP

The optional `matrix/opencloud-mcp.yml` module gives both MindRoom agents access to the official
[`opencloud-eu/opencloud-mcp`](https://github.com/opencloud-eu/opencloud-mcp) server. The compose file
uses `opencloudeu/opencloud-mcp` from Docker Hub, pinned by digest, and exposes read and write tools
subject to the dedicated assistant account's permissions and the restrictions in the README.

**History:** the superseded iteration used the individually maintained
[`adrianofoschi/opencloud-mcp`](https://github.com/adrianofoschi/opencloud-mcp) with two read-only
tools and a shared Bearer secret. Its earlier demo results are history, not validation of this
replacement.

Implementation requirements:

- **Module and image:** add `matrix/opencloud-mcp.yml` after `matrix/mindroom.yml`; start the official
  server with `--listen :8090`, without a fixed user, and with `OPENCLOUD_URL=http://opencloud:9200`.
  Use the digest-pinned multi-architecture `opencloudeu/opencloud-mcp` image. Pass through
  `OPENCLOUD_MCP_READ_ONLY` with default `false` and `OPENCLOUD_MCP_TOOLSETS` with default empty
  (all groups). Do not publish a port or create a Traefik route; do not assume a healthcheck that the
  image does not provide.
- **Network:** attach only MCP to both `opencloud-net` and `mindroom-net`; MindRoom stays off
  `opencloud-net` and reaches OpenCloud through MCP.
- **MindRoom authentication:** use `OPENCLOUD_MCP_BASIC_AUTH` as the base64 payload of
  `account:app-token`. MindRoom adds `Basic ` and sends `Authorization: Basic <payload>` per request
  to `http://opencloud-mcp:8090/mcp`, with `allow_private_network: true`. This variable enables the
  MCP entry, the `mcp_opencloud` toolkit and the agent instruction; without it, the baseline remains
  unchanged. The rendered configuration must contain only the runtime reference, never the plaintext
  secret. Document header generation, expiration and rotation in the README.
- **Remove superseded configuration:** remove the old shared Bearer secret, server-side
  account/app-token variables, Tika URL and read/download-limit pass-throughs, and the module's
  `PROXY_ENABLE_APP_AUTH` plus `START_ADDITIONAL_SERVICES` auth-app prerequisite. OpenCloud 9.0.0 and
  newer starts `auth-app` itself and accepts app tokens; retain the old settings only as a note for
  older versions whose documentation requires them.
- **Account and roles:** use a dedicated non-administrator OpenCloud account, an expiring app token
  and membership only in intended spaces. Document that **Can view** allows reading and **Can edit**
  also allows writing, and recommend the viewer role wherever writing is unnecessary.
- **Tools:** document all 57 tools in the ten groups `spaces`, `files`, `search`, `trash`, `versions`,
  `sharing`, `people`, `tags`, `activity` and `apps`. The module default is all tools;
  `OPENCLOUD_MCP_READ_ONLY=true` offers only the 26 read tools, and `OPENCLOUD_MCP_TOOLSETS` selects
  groups. Record that all 57 send roughly 55–59 KB of serialized tool definitions, including schemas,
  with every model request (the exact size depends on JSON serialization), and that fewer groups save tokens.
- **Agent instruction:** use the model-visible `opencloud_` prefix. For a trailing file name and
  `https://<host>/f/<id>`, call `opencloud_get_item` with the URL-decoded part after `/f/` as `id`,
  then call `opencloud_read_file` with the returned `space` and `path`. `get_item` takes `id` instead
  of `space` and `path`; `read_file` takes `space` (name or ID) and `path`. Modify, move, share or
  delete only on an explicit user request, report the action, report missing permissions or failures,
  and never invent content.
- **README limits:** retain clear warnings for (a) cross-room use of the assistant account's rights,
  including modify/move/trash/share-with-people/create-public-link operations in every allowed space,
  even from another space's room; (b) disclosure of read contents to the model provider; (c) the
  server's **Lab status** and testing-not-production warning; (d) tool-description token overhead;
  and (e) direct PDF text-layer reading without Tika versus content search's continuing dependency on
  OpenCloud full-text search. Recommend read-only mode or toolsets without write tools, and a viewer
  role where writing is unnecessary.

Validation status (coding agent, 2026-12-20):

- [x] `docker compose config -q` passes for the demo combination with MindRoom and MCP, including
      Collabora plus `search/tika.yml` and Euro Office plus `search/tika.yml`, without warnings. A missing
      required variable names `OPENCLOUD_MCP_BASIC_AUTH`; omitting the module and the variable leaves the
      previous rendered baseline byte-identical. The rendered image, command, networks, dependencies and
      optional variable pass-throughs were checked.
- [x] `mindroom config validate` passes in the pinned MindRoom image, offline and without ports, with and
      without the module. The inner YAML, Basic runtime reference, both agents' toolkits and instructions
      were checked. A recursive check of the rendered Compose found the test secret only in MindRoom's
      environment, never in the inline configuration.
- [x] Renovate's local manager detects `opencloudeu/opencloud-mcp` with `currentValue: 0.2` and the pinned
      `currentDigest`; the package rule disables automerge.
- [x] `docker buildx imagetools inspect` confirms the pinned digest and linux/amd64 plus linux/arm64. The
      official v0.2.0 release binary's local stdio `tools/list` with dummy configuration confirms 57 tools
      in ten groups and 26 with `readOnlyHint`, without an OpenCloud backend. The complete JSON-RPC line
      measures 55,439 bytes; the tools array measures 59,398 bytes with Python's default JSON spacing.
      These sizes cover the serialized definitions, not just description text.
- [x] Live inventory on the demo stack (2026-12-20, OpenCloud 9.3.0): MindRoom connects at startup and
      lists 57 tools. Probe containers list 26 tools with `OPENCLOUD_MCP_READ_ONLY=true` (30,538 bytes),
      18 with `OPENCLOUD_MCP_TOOLSETS=files,search,versions` (8 of them writing) and 10 with both.
- [x] Demo test with Mistral and a real key (2026-12-20): an unauthenticated request receives 401; a file
      shared in a space room is read through `get_item` by id (answer after 5 s); a new file is created in
      a subfolder; a line is appended to an existing file and OpenCloud keeps the earlier version; as a
      viewer the write is refused with 403.
- [ ] Still open: the same with Claude (the demo had no valid Anthropic API key), cross-room
      consequences, sharing tools, and the rest of this list: verify that an unauthenticated request receives 401,
      per-request Basic/app-token authentication, read and explicitly requested writes through chat,
      read-only and narrowed-toolset behavior, viewer-role refusal of writes, cross-room consequences,
      missing-permission errors, and no invented content. Rehearse app-token expiration and rotation.
- [ ] Read a PDF through its text layer without an MCP Tika setting, and test content search separately
      with OpenCloud full-text search provided by `search/tika.yml`.

Read-only source basis for this revision: the official v0.2.0 documentation and source at commit
`94bab8050f17de081636a3a43e16c2cd6e55d6b6`, and current `main` at commit
`a32aadcfc18cdbd87db9a26884671fa1077514d9`. Current `main` documents newer search and OIDC options;
those are not assumed for the pinned 0.2 image. These source, registry and binary checks are not a live
interoperability test.

## Open questions

- Do shared folders outside of project spaces get a chat too? Today only project spaces do.
- Is it enough that a removed member leaves the room only when a moderator opens the tab? A
  service with a bot account would remove at once, see step 2.
- Users who only use Element accept the invitation to a space room by hand.
- A second sign-in to Element Web, in another browser profile, ends on "Confirm your digital
  identity" and does not reach the rooms. The first sign-in creates cross-signing keys, and
  every later device has to be verified against them although no room is encrypted. Seen on
  the demo stack (2026-12-18) with two accounts, also through "Open in Element" of the
  extension; the first Element device of an account opens the room. Whether the policy of the
  next item prevents it is not tested.
- Element Web still offers encryption although the server refuses it. It reads a policy
  (`io.element.e2ee` with `force_disable`) from `/.well-known/matrix/client` of the server
  name. Tuwunel cannot add that field, so the proxy would have to serve the file. Not tested:
  the demo has no listener on port 443, where Element looks for it.
- Is the local part of the Matrix account always the OpenCloud user name in lower case? Seen
  with the demo names and with upper case and a dot. Not checked: names with characters that
  are no valid local part (umlauts, spaces), where Tuwunel falls back to another name.
- Host names, certificates and the client secret for production.
- Could per-user OpenID Connect with RFC 8693 token exchange remove limit (a), so that each person
  acts with their own rights instead of the shared assistant account? The
  [v0.2.0 sign-in documentation](https://github.com/opencloud-eu/opencloud-mcp/blob/94bab8050f17de081636a3a43e16c2cd6e55d6b6/docs/sign-in.md#keycloak)
  refers to Keycloak 26.6 and newer but says this was not run against the server;
  [current main](https://github.com/opencloud-eu/opencloud-mcp/blob/a32aadcfc18cdbd87db9a26884671fa1077514d9/docs/sign-in.md#keycloak)
  reports Keycloak 26.8. Resource/audience support depends on the Keycloak version and setup, also see
  the [MCP authorization](https://www.keycloak.org/securing-apps/mcp-authz-server) and
  [token exchange](https://www.keycloak.org/securing-apps/token-exchange) guides. Compatibility therefore
  remains open. This is out of scope for issue 36 and is neither implemented nor validated here.
