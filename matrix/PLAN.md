# Matrix chat in OpenCloud: plan

Status and plan for the chat integration that starts with the modules in this directory.
The modules are adjusted to the decisions below (step 0, tested), and the web extension of
step 1 is built in here; its acceptance on the demo stack is open. This file is updated as the work proceeds.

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
- **The members of a space room follow the members of the OpenCloud space.** OpenCloud leads,
  the sync runs only towards Matrix.
- **Users are found by name.** Inside OpenCloud the extension searches with the user search of
  OpenCloud, like the sharing dialog. The user search of Tuwunel lists every account of the
  server (`TUWUNEL_DIRECTORY__USERS__SHOW_ALL_LOCAL=true`), so Element finds them by name too.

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

### Step 2: space rooms and member sync

A small service `matrix-space-sync` as a compose module of its own (`matrix/space-sync.yml`,
image added by the schema in `AGENTS.md`).

- **OpenCloud side:** reads all project spaces and their members through the Graph API with a
  service account.
- **Matrix side:** an application service with a bot account. It creates one room per project
  space (alias from the space id, name of the space), invites new members and removes those who
  left. "Can manage" becomes moderator.
- **Trigger:** periodically, and the extension triggers a sync when someone opens the chat of a
  space.
- **Accounts appear at the first sign-in to the chat.** A member without an account is invited
  by the next run after that sign-in. The extension accepts invitations of the bot
  automatically.
- **Extension:** a "Chat" panel in the sidebar of a space, a folder and a file, with the
  timeline and the composer of the space room.

### Step 3: files

- File action "Share in chat": creates an OpenCloud link and sends it to the room. The file and
  its permissions stay in OpenCloud.
- Attachments in the composer through the OpenCloud file picker instead of an upload to the chat.
- OpenCloud links in the timeline show as a file card and open the file in OpenCloud.

### Step 4: finish

- Notifications for new messages.
- German and English texts.
- Documentation in the README and in `.env.example`.

## Open questions

- May members with "Can view" write in the room or only read?
- Do only project spaces get a room, or shares too?
- Which permission does the service account need to read all spaces and their members through
  the Graph API?
- Can accepting the invitation be avoided in Tuwunel (admin command `force-join-room`)? That
  matters for users who only use Element.
- What happens to the room when a space is disabled or deleted?
- Element Web still offers encryption although the server refuses it. It reads a policy
  (`io.element.e2ee` with `force_disable`) from `/.well-known/matrix/client` of the server
  name. Tuwunel cannot add that field, so the proxy would have to serve the file. Not tested:
  the demo has no listener on port 443, where Element looks for it.
- Is the local part of the Matrix account always the OpenCloud user name in lower case? Seen
  with the demo names and with upper case and a dot. Not checked: names with characters that
  are no valid local part (umlauts, spaces), where Tuwunel falls back to another name.
- Host names, certificates and the client secret for production.
