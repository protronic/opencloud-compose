# OpenCloud Compose

This repository provides Docker Compose configurations for deploying OpenCloud in various environments.

> [!IMPORTANT]
> Please use the [official docs](https://docs.opencloud.eu/docs/admin/getting-started/container/docker-compose/docker-compose-base) for a **Production Deployment**.

## Overview

OpenCloud Compose offers a modular approach to deploying OpenCloud with several configuration options:

- **Standard deployment** with Traefik reverse proxy and Let's Encrypt certificates or certificates from files
- **External proxy** support for environments with existing reverse proxies (like Nginx, Caddy, etc.)
- **Collabora Online** integration for document editing
- **Euro Office** integration for document editing
- **Keycloak and LDAP** integration for centralized identity management
- **Full text search** with Apache Tika for content extraction and metadata analysis
- **HEIC, HEIF and AVIF previews** with imagor
- **Monitoring** with metrics endpoints for observability and performance monitoring
- **Radicale** integration for Calendar and Contacts
- **ClamAV** antivirus scanning with ClamAV

## Quick Start Guide

### Prerequisites

- Docker and Docker Compose v2 installed.
- Domain names pointing to your server (for production deployment)
- Basic understanding of Docker Compose concepts

> [!IMPORTANT]
> Please use the docker installation guide from the [Official Documentation](https://docs.docker.com/engine/install/) to ensure using docker compose v2. Official linux distro package repositories might still contain docker compose v1, e.g. Debian 12 "Bookworm". Using docker compose v1 will lead to a broken docker deployment.

### Local Development

1. **Clone the repository**:
   ```bash
   git clone https://github.com/opencloud-eu/opencloud-compose.git
   cd opencloud-compose
   ```

2. **Create environment file**:
   ```bash
   cp .env.example .env
   ```

   > **Note**: The repository includes `.env.example` as a template with default settings and documentation. Your actual `.env` file is excluded from version control (via `.gitignore`) to prevent accidentally committing sensitive information like passwords and domain-specific settings.

3. **Set admin password**:
   set `INITIAL_ADMIN_PASSWORD=your_secure_password` environment variable in your `.env` file
4. **Domain**:
   optionally, set `OC_DOMAIN=your-domain.com` to overwrite the default `cloud.opencloud.test`
5. **Configure deployment options**:

   You can deploy using explicit `-f` flags:
   ```bash
   docker compose -f docker-compose.yml -f traefik/opencloud.yml up -d
   ```

   Or by adding the `COMPOSE_FILE` variable in `.env`:
   ```
   COMPOSE_FILE=docker-compose.yml:traefik/opencloud.yml
   ```

   Then simply run:
   ```bash
   docker compose up -d
   ```

6. **Add local domains to `/etc/hosts`** (for local development only):
   ```
   127.0.0.1 cloud.opencloud.test
   127.0.0.1 traefik.opencloud.test
   127.0.0.1 keycloak.opencloud.test
   ```

7. **Access OpenCloud**:
   - URL: https://cloud.opencloud.test
   - Username: `admin`
   - Password: value of your `INITIAL_ADMIN_PASSWORD`

## Deployment Options

### With Keycloak and LDAP using a Shared User Directory

OpenCloud can be deployed with Keycloak for identity management and LDAP for the shared user directory:

> **DNS Requirements**: This setup requires DNS entries for both the main OpenCloud domain and the Keycloak subdomain. Configure DNS A/AAAA records for your domains (e.g., `cloud.example.com`, `keycloak.example.com`) or use a wildcard DNS entry (`*.example.com`).

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f idm/ldap-keycloak.yml -f traefik/opencloud.yml -f traefik/ldap-keycloak.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:idm/ldap-keycloak.yml:traefik/opencloud.yml:traefik/ldap-keycloak.yml
```

> **For local development only**: Add to `/etc/hosts`:
> ```
> 127.0.0.1 keycloak.opencloud.test
> ```

This setup includes:
- Keycloak for authentication and identity management
- Shared LDAP server as a user directory with demo users and groups
- Integration with Keycloak using OpenCloud clients (`web`, `OpenCloudDesktop`, `OpenCloudAndroid`, `OpenCloudIOS`)

### With Collabora Online

> [!NOTE]
> Collabora Online and [Euro Office](#with-euro-office) are mutually exclusive web office backends — both use the same `collaboration` (WOPI) service, which runs inside the main OpenCloud process. Enable only one of them at a time.

Include Collabora for document editing using either method:

> **DNS Requirements**: This setup requires DNS entries for the main OpenCloud domain and the Collabora subdomain. The WOPI server is served by OpenCloud on the main domain, so it does not need its own subdomain. Configure DNS A/AAAA records for your domains (e.g., `cloud.example.com`, `collabora.example.com`) or use a wildcard DNS entry (`*.example.com`).

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f weboffice/collabora.yml -f traefik/opencloud.yml -f traefik/collabora.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:weboffice/collabora.yml:traefik/opencloud.yml:traefik/collabora.yml
```

> **For local development only**: Add to `/etc/hosts`:
> ```
> 127.0.0.1 collabora.opencloud.test
> ```

> [!IMPORTANT]
> **Upgrading from a previous setup**: The `collaboration` (WOPI) service no longer runs as a separate container or on its own `wopiserver.*` domain — it now runs inside the main OpenCloud process and is served by the OpenCloud proxy on the main domain under the `/wopi` and `/collaboration` paths. When upgrading:
> - Pull the latest compose files and recreate the stack (`docker compose up -d`). The old `collaboration` container is removed automatically.
> - You can retire the `wopiserver.*` DNS entry (and its `/etc/hosts` line), its reverse-proxy/Traefik route, and the `WOPISERVER_DOMAIN` variable in `.env` — all are now unused.
> - If you run behind an external proxy, make sure it forwards `/wopi` and `/collaboration` on the OpenCloud domain to OpenCloud (port 9200). Forwarding the whole OpenCloud domain, as already configured, covers this.

### With Euro Office

> [!NOTE]
> Euro Office and [Collabora Online](#with-collabora-online) are mutually exclusive web office backends — both use the same `collaboration` (WOPI) service, which runs inside the main OpenCloud process. Enable only one of them at a time.

Include Euro Office for document editing using either method:

> **DNS Requirements**: This setup requires DNS entries for the main OpenCloud domain and the Euro Office subdomain. The WOPI server is served by OpenCloud on the main domain, so it does not need its own subdomain. Configure DNS A/AAAA records for your domains (e.g., `cloud.example.com`, `euro-office.example.com`) or use a wildcard DNS entry (`*.example.com`).

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f weboffice/euro-office.yml -f traefik/opencloud.yml -f traefik/euro-office.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:weboffice/euro-office.yml:traefik/opencloud.yml:traefik/euro-office.yml
```

> **For local development only**: Add to `/etc/hosts`:
> ```
> 127.0.0.1 euro-office.opencloud.test
> ```

> [!IMPORTANT]
> Set a strong `EURO_OFFICE_JWT_SECRET` in your `.env` file for production. The default value (`changeme`) is intended for local development only.

> [!NOTE]
> Upgrading from a previous setup? See [Upgrading from a previous setup](#with-collabora-online) under Collabora Online — the WOPI server changes (no more separate container or `wopiserver.*` domain) apply to Euro Office as well.

### With Full Text Search

Enable full text search capabilities with Apache Tika using either method:

> **DNS Requirements**: This setup requires DNS entries for the main OpenCloud domain. Configure a DNS A/AAAA record for your domain (e.g., `cloud.example.com`) or use a wildcard DNS entry (`*.example.com`).

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f search/tika.yml -f traefik/opencloud.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:search/tika.yml:traefik/opencloud.yml
```

This setup includes:
- Apache Tika for text extraction and metadata analysis from various file formats
- Full text search functionality in the OpenCloud interface
- Support for documents, PDFs, images, and other file types

**Tika Image Variant:**
By default, OpenCloud Compose uses the base variant of `apache/tika` which provides:
- Smaller image size (~300MB vs ~1.2GB for the full variant)
- Faster container startup and deployment
- Core text extraction functionality for common document formats (PDF, Office docs, text files, etc.)

The base variant is recommended for most use cases. If you need advanced features like specialized OCR processing or specific image format support, you can switch to the full variant by setting `TIKA_DOCKER_VARIANT=full` in your `.env` file.

### Thumbnails

The thumbnails service of OpenCloud runs in its own `thumbnails` container, started from the same image as `opencloud`. Decoding untrusted images is a classic attack surface, so it happens in a container without access to the config, the secrets or the data of OpenCloud: a read-only filesystem, no capabilities and only the internal `thumbnails-net` network, which has no route to the outside. The service has no authentication, so never publish its port or route to it through the reverse proxy.

The webdav service posts the source images to `http://thumbnails:9186`. The additional container needs about 50 MB of RAM.

### With imagor Previews

The OpenCloud image ships no libheif on purpose, so a heic, heif or avif is refused with `406 unreadable image`. imagor reads those formats. Enable it using either method:

> **Version Requirement**: This setup needs OpenCloud 9.0.0 or newer and Docker Compose 2.24.4 or newer, which understands the `!override` tag.

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f thumbnails/imagor.yml -f traefik/opencloud.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:thumbnails/imagor.yml:traefik/opencloud.yml
```

This setup includes:
- imagor as the preview generator OpenCloud posts source images to, replacing the `thumbnails` container, which is scaled to 0
- Previews for heic, heif and avif files, including image sequences, in the file list and the preview app
- imagor on an internal network without a route to the outside, with a read-only filesystem and no capabilities

Set `THUMBNAILS_ADDITIONAL_SOURCE_TYPES` in `.env` to announce previews for further formats imagor reads.

**ImageMagick Variant:**
libvips does not read PSD, XCF, BMP and some legacy formats. The `ghcr.io/cshum/imagor-magick` image adds ImageMagick for those. It is slower, needs more memory and widens the attack surface, so imagor recommends the standard image for most setups. To use it anyway, set `IMAGOR_DOCKER_IMAGE=ghcr.io/cshum/imagor-magick` in your `.env` file and add the mime types to `THUMBNAILS_ADDITIONAL_SOURCE_TYPES`.

### With the Yjs Server

The yjs server enables collaborative editing of files. The browser connects to `wss://{OC_DOMAIN}/yjs`. The OpenCloud proxy forwards this route to the yjs container, so no extra DNS entry or port is needed.

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f yjs/yjs.yml -f traefik/opencloud.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:yjs/yjs.yml:traefik/opencloud.yml
```

The service keeps documents in memory only. All users of one file must reach the same instance, so run a single instance.

### With Radicale

Enable CalDAV (calendars, to-do lists) and CardDAV (contacts) server.

> **DNS Requirements**: This setup requires DNS entries for the main OpenCloud domain. Configure a DNS A/AAAA record for your domain (e.g., `cloud.example.com`) or use a wildcard DNS entry (`*.example.com`).

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f radicale/radicale.yml -f traefik/opencloud.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:radicale/radicale.yml:traefik/opencloud.yml
```

This setup includes:
- Radicale as a CalDAV (calendars, to-do lists) and CardDAV (contacts) server
- Users access to a Personal Calendar and Addressbook

### With Matrix Chat

[Tuwunel](https://github.com/matrix-construct/tuwunel) is a Matrix homeserver, [Element Web](https://github.com/element-hq/element-web) is the chat client in the browser. Users sign in with their OpenCloud account through Keycloak. Element Web opens in a browser tab of its own, it is not embedded in OpenCloud.

```bash
COMPOSE_FILE=docker-compose.yml:yjs/yjs.yml:traefik/opencloud.yml:idm/ldap-keycloak.yml:traefik/ldap-keycloak.yml:matrix/tuwunel.yml:matrix/keycloak-client.yml:traefik/matrix.yml
```

| File | Purpose |
| ---- | ------- |
| `matrix/tuwunel.yml` | Tuwunel and Element Web |
| `matrix/mindroom.yml` | MindRoom: AI agents "Claude" and "Mistral" as Matrix users (optional) |
| `matrix/opencloud-mcp.yml` | Official OpenCloud read/write tools for both MindRoom agents (optional); add after `matrix/mindroom.yml` |
| `matrix/keycloak-client.yml` | Creates the client `tuwunel` in the `openCloud` realm of `idm/ldap-keycloak.yml` when it is missing |
| `traefik/matrix.yml` | Routes `MATRIX_DOMAIN` and `MATRIX_CHAT_DOMAIN` through Traefik |
| `external-proxy/matrix.yml` | Publishes Tuwunel on `127.0.0.1:8008` and Element Web on `127.0.0.1:8009` for an external proxy |
| `matrix/local-ca.yml` | Local testing: Tuwunel trusts the private CA in the certs directory |
| `matrix/demo-external-site.yml` | Demo server: configures the chat web extension and adds Element Web to the OpenCloud app menu |

Set `MATRIX_DOMAIN`, `MATRIX_CHAT_DOMAIN` and `MATRIX_OIDC_CLIENT_SECRET` in `.env`. Both domains need DNS entries and certificates like the OpenCloud domain. Inline `configs` need Docker Compose v2.23.1 or later.

- **Server name:** `MATRIX_SERVER_NAME` (default: `MATRIX_DOMAIN`) is part of every user and room id. It cannot be changed after the first start.
- **Accounts:** an account is created at the first sign-in through Keycloak and is named like the Keycloak user. The first account becomes the server admin. Registration with a password is disabled.
- **Another identity provider:** leave out `matrix/keycloak-client.yml`, create a confidential client with the redirect URI `https://<MATRIX_DOMAIN>/_tuwunel/sso/callback/<client id>` there and set `MATRIX_OIDC_ISSUER_URL`, `MATRIX_OIDC_CLIENT_ID` and `MATRIX_OIDC_CLIENT_SECRET`.
- **External proxy:** forward `MATRIX_DOMAIN` to port 8008 and `MATRIX_CHAT_DOMAIN` to port 8009.
- **Federation:** disabled by default, enable it with `MATRIX_FEDERATION=true`.
- **Encryption:** disabled on the server. Encryption cannot be enabled in a room, and encrypted messages are rejected. Element Web still shows its switch for encryption and a notice in unencrypted rooms; the switch has no effect.
- **Finding users:** the user search of Element finds every account of the homeserver by name. An account exists after the first sign-in to the chat; before that a user can only be invited by the full address (`@<username>:<server name>`).
- **Other clients:** Tuwunel runs its built-in OIDC server, so Element X and other clients with the next-generation Matrix login can sign in.

The chat inside OpenCloud is the web extension `matrix-chat` ([protronic/web-app-matrix-chat](https://github.com/protronic/web-app-matrix-chat), see [web-app-submodules/README.md](web-app-submodules/README.md)): a "Chat" menu entry with room list, timeline and composer. Users sign in through a popup that closes by itself when the Keycloak session of OpenCloud exists. Add `matrix-chat` to `OC_WEB_APPS`, build it and set the URLs under which the browser reaches the homeserver and Element Web (with the port when it is not 443) in `config/opencloud/apps.yaml`:

```yaml
matrix-chat:
  config:
    # required: URL of the Matrix homeserver (MATRIX_DOMAIN)
    homeserverUrl: "https://matrix.example.org"
    # optional: URL of Element Web (MATRIX_CHAT_DOMAIN) for the "Open in Element" links
    elementWebUrl: "https://chat.example.org"
    # optional: false turns off the unread counter in the top bar, its background
    # requests to the homeserver and the browser notifications (default: true)
    #notifications: false
    # optional, forthcoming matrix-chat release: dedicated OpenCloud assistant
    # account and agents to invite into its space rooms; both settings are needed
    #assistantUser: "kiext"
    #assistantMatrixIds: ["@mindroom_claude:matrix.example.org", "@mindroom_mistral:matrix.example.org"]
```

`assistantUser` (the OpenCloud user name, compared case-insensitively) and `assistantMatrixIds` (up to ten unique, full Matrix IDs) are **forthcoming** optional `matrix-chat` settings. Both must be present and valid; otherwise the extension behaves as before. When enabled, direct or group membership of the assistant account in a space controls whether the listed agents are invited and retained during space-room setup and reconciliation. If the account is not a member, a moderator's reconciliation removes the agents. The Matrix ID derived from `assistantUser` is never invited, and the agents never become moderators. See [AI agents](#ai-agents-mindroom) for the account, invitation and security requirements.

While OpenCloud is open in a browser tab, a chat symbol in the top bar counts unread messages and invitations. Users can turn on browser notifications in the "Chat" view. There is no push while the browser is closed; use Element for that.

`matrix/tuwunel.yml` covers the rest: the homeserver is listed under `connect-src` of the content security policy, and `OC_DOMAIN` is an approved redirect host, so the popup shows no approval page.

To show Element Web in the OpenCloud app menu too, build the `external-sites` web extension (`OC_WEB_APPS`) and add the site to `config/opencloud/apps.yaml`. The entry opens Element Web in a new tab. Embedding (`target: embedded`) does not work: the last page of the sign-in refuses to be shown in a frame.

```yaml
external-sites:
  config:
    sites:
      - name: Element
        url: "https://chat.example.org"
        target: external
        icon: chat-3
```

For a local test with `.env.demo-server.example`, use the Matrix `COMPOSE_FILE` line of that file. Tuwunel verifies the certificate of Keycloak, so the certificates in `certs/` have to be signed by a CA that is stored there as `rootCA.pem` (`MATRIX_CA_FILE`).

#### AI agents (MindRoom)

[MindRoom](https://github.com/mindroom-ai/mindroom) optionally adds two AI agents as Matrix users: `@mindroom_claude` uses the Anthropic API and `@mindroom_mistral` uses the Mistral API. MindRoom is not a homeserver; Tuwunel remains the homeserver.

Address an agent in a room with `@claude` or `@mistral` as plain text, with its full ID (`@mindroom_claude:<server name>`, for example `@mindroom_claude:example.org`), or with a Matrix mention in Element or the OpenCloud chat. Without an address, nobody answers (`reply_mode: mentions`). Agents answer in the room, not in threads (`thread_mode: room`), because the OpenCloud chat has no threads.

To enable the agents without file access, add `matrix/mindroom.yml` after `matrix/tuwunel.yml` in `COMPOSE_FILE`:

```bash
COMPOSE_FILE=docker-compose.yml:yjs/yjs.yml:traefik/opencloud.yml:idm/ldap-keycloak.yml:traefik/ldap-keycloak.yml:matrix/tuwunel.yml:matrix/mindroom.yml:matrix/keycloak-client.yml:traefik/matrix.yml
```

For optional OpenCloud file access with read and write tools, insert `matrix/opencloud-mcp.yml` directly after `matrix/mindroom.yml` in that line and configure the variables below. Leave all `OPENCLOUD_MCP_*` variables unset or empty when the module is not included.

Compose stops with the name of the variable if a required variable is missing.

| Name | Meaning |
| ---- | ------- |
| `MINDROOM_API_KEY` | **Required.** Protects the dashboard and API, although neither is published. |
| `MINDROOM_AS_TOKEN` | **Required.** Application-service token MindRoom uses to authenticate to Tuwunel. Generate it with `openssl rand -hex 32`. |
| `MINDROOM_HS_TOKEN` | **Required.** Application-service token Tuwunel uses for MindRoom. Generate a different token with `openssl rand -hex 32`. |
| `ANTHROPIC_API_KEY` | **Required.** API key for the Claude agent and the default model. |
| `MISTRAL_API_KEY` | **Required.** API key for the Mistral agent. |
| `MINDROOM_CLAUDE_MODEL` | **Optional.** Claude model ID; the default is listed in `matrix/mindroom.yml` and `.env.example`. |
| `MINDROOM_MISTRAL_MODEL` | **Optional.** Mistral model ID; the default is listed in `matrix/mindroom.yml` and `.env.example`. |
| `MINDROOM_CLAUDE_CONTEXT_WINDOW`, `MINDROOM_MISTRAL_CONTEXT_WINDOW` | **Optional.** Context window of the model in tokens; MindRoom uses it to compact long conversations. Check the model card when you change a model. |
| `MINDROOM_ADMINS` | **Optional.** JSON list of platform administrator Matrix user IDs; default `[]`. |
| `MINDROOM_ROOM_INVITES` | **Optional.** JSON list of users invited to the managed room; default `[]`. |
| `MINDROOM_ACCEPT_INVITES_FROM` | **Optional.** JSON list of users whose invitations to additional rooms the agents accept; default `[]`. |
| `MINDROOM_ROOM_NAME` | **Optional.** Display name of the managed room. |
| `MINDROOM_TIMEZONE` | **Optional.** IANA timezone for dates, times and schedules. |
| `MINDROOM_DATA_DIR` | **Optional.** Local data directory; it must be owned by UID/GID 1000:1000. |
| `MINDROOM_DOCKER_IMAGE` | **Optional.** Docker image for the MindRoom container. |
| `MINDROOM_DOCKER_TAG` | **Optional.** Docker tag for the MindRoom container; defaults to the pinned version. |

In `.env`, enclose the JSON lists in single quotes, for example `MINDROOM_ROOM_INVITES='["@alan:example.org"]'`.

At first start, MindRoom creates the accounts `@mindroom_claude`, `@mindroom_mistral`, `@mindroom_router` and `@mindroom_user`, the managed room (alias `#assistants:<server name>`, display name from `MINDROOM_ROOM_NAME`) and a space named "MindRoom". With an empty `MINDROOM_ROOM_INVITES`, nobody is invited; enter at least one user. Users in `MINDROOM_ACCEPT_INVITES_FROM` can invite the agents to other rooms; there, every member who has joined can talk to the agent.

`MINDROOM_ACCEPT_INVITES_FROM` defaults to `[]` in this module, so the agents accept no invitations to additional rooms; this does not prevent them from joining their managed room. For the forthcoming chat-extension settings to invite agents into space rooms, allow all local users with a glob such as:

```bash
MINDROOM_ACCEPT_INVITES_FROM='["@*:matrix.example.org"]'
```

Replace `matrix.example.org` with `MATRIX_SERVER_NAME`. Each entry is matched case-sensitively against the inviter's full Matrix ID using Python `fnmatchcase` glob rules. **Security consequence:** a broad pattern lets every matching local user who is able to invite an agent make it join that room. Once joined, the room's members can address it and, with the optional MCP module, can use the MCP tools granted to the assistant account; see the warning below. Use exact Matrix IDs instead of a broad glob unless that exposure is intentional.

**Application service:** registration with a password remains disabled, so MindRoom registers its accounts as an application service. `matrix/mindroom.yml` places the registration in Tuwunel's `appservice_dir`: `id: mindroom`, an exclusive `@mindroom_*` namespace on its own server name, and no URL (`url: null`). If an `id` of `mindroom` or the same `as_token` has already been registered through the admin room, Tuwunel aborts loading application services at startup. Before starting it, run `!admin appservices unregister mindroom` in the admin room.

**Where data goes:** a message that an agent answers is sent, together with the room's conversation history that MindRoom includes as context, to Anthropic (Claude) or Mistral. Mistral uses `api.mistral.ai` and its OpenAI-compatible endpoint `/openai/v1`, which Mistral's documentation calls "public preview". Room topics and summaries use `models.default` (Claude). Memory is off (`memory: none`): the default (`mem0` with an OpenAI embedder) sends a request to `api.openai.com` with every message, even when no OpenAI model is configured. Without the optional OpenCloud MCP module below, no tools are enabled; voice and knowledge bases are disabled. A known limitation of the pinned version is that MindRoom downloads default avatars for agents and the room from `raw.githubusercontent.com` (`mindroom-ai/assets`); this cannot be disabled.

**Network and configuration:** the container is on its own network (`mindroom-net`) only with Tuwunel, so it cannot reach OpenCloud, Keycloak, LDAP or databases. It needs outbound access to the model APIs. The dashboard (port 8765) is not published and has no Traefik route. Compose generates `config.yaml` from `.env` and mounts it read-only. Make changes through `.env`, not through the dashboard. A value that only changes the generated `config.yaml` (models, room name, user lists, timezone) does not make `docker compose up -d` recreate the container; apply it with `docker compose up -d --force-recreate --no-deps mindroom`.

**Measured size:** the image is about 7.2 GB unpacked and the idle container uses about 390 MB RAM. Two `nio` warnings at startup ("Error validating RoomResolveAliasResponse") are harmless.

##### Optional OpenCloud file access (MCP)

`matrix/opencloud-mcp.yml` adds the official [`opencloud-eu/opencloud-mcp`](https://github.com/opencloud-eu/opencloud-mcp) server. The compose file uses `opencloudeu/opencloud-mcp` from Docker Hub and pins the multi-architecture image by digest. Both agents receive the `mcp_opencloud` toolkit with read and write tools, subject to the account's OpenCloud permissions and the restrictions below. Add the module after `matrix/mindroom.yml` as shown above, and configure the following variables in `.env`:

| Name | Meaning |
| ---- | ------- |
| `OPENCLOUD_MCP_BASIC_AUTH` | **Required with the module.** Base64 payload for `Authorization: Basic <payload>`, generated from the dedicated account name and its app token as shown below. MindRoom adds the `Basic ` scheme and sends the header with every request; do not include the scheme in this variable. |
| `OPENCLOUD_MCP_READ_ONLY` | **Optional.** Defaults to `false`, so the module offers all tools, including writes. Set it to `true` to offer only the 26 read tools (fewer when `OPENCLOUD_MCP_TOOLSETS` also narrows the groups). |
| `OPENCLOUD_MCP_TOOLSETS` | **Optional.** Comma-separated tool groups to offer. The default is empty, which selects all ten groups; it can be combined with `OPENCLOUD_MCP_READ_ONLY=true`. |
| `OPENCLOUD_MCP_DOCKER_IMAGE` | **Optional.** Docker image for the MCP container; defaults to `opencloudeu/opencloud-mcp`. |
| `OPENCLOUD_MCP_DOCKER_TAG` | **Optional.** Docker tag for the MCP container; defaults to the pinned version. |

The pinned server offers **57 tools in ten groups**: `spaces`, `files`, `search`, `trash`, `versions`, `sharing`, `people`, `tags`, `activity` and `apps`. The module default is all 57 tools, not a read-only subset. `OPENCLOUD_MCP_READ_ONLY=true` offers only the 26 read tools; `OPENCLOUD_MCP_TOOLSETS` selects only the named groups. For example, `OPENCLOUD_MCP_TOOLSETS=files,search` limits the toolkit to those two groups.

**Account, space role and app token.** Create a dedicated OpenCloud assistant account through your normal user management, or reuse an existing dedicated non-administrator account; do not use your personal or administrator account. Add the account only to the intended spaces. The OpenCloud role **"Can view"** (German UI: **"Kann anzeigen"**) allows reading; **"Can edit"** (German UI: **"Kann bearbeiten"**) also allows writing, subject to the account's other permissions. The assistant account must belong to a space before the agents can access that space's files. Use the viewer role wherever writing is not needed.

Create an app token with the following command, or in the account settings of OpenCloud:

```bash
opencloud auth-app create --user-name=<account> --expiration=<duration>
```

Generate the value for `OPENCLOUD_MCP_BASIC_AUTH` with this command, replacing the placeholders with the dedicated account name and the new app token:

```bash
printf '%s' '<Konto>:<App-Token>' | base64 -w0
```

Set the command's output as `OPENCLOUD_MCP_BASIC_AUTH`, without adding `Basic ` or a newline. MindRoom uses it in `Authorization: Basic <payload>` at `http://opencloud-mcp:8090/mcp`, with `allow_private_network: true`. The server runs in HTTP mode with sign-in per request (`--listen :8090`, without a fixed user), so every request carries its own credentials and acts as the dedicated assistant account; this is not a shared Bearer secret between MindRoom and the server.

App tokens expire. Choose the expiration deliberately, record the expiry date and rotate the token before it ends. Create a replacement, regenerate `OPENCLOUD_MCP_BASIC_AUTH`, update `.env`, and recreate MindRoom so that its generated inline configuration and environment are refreshed:

```bash
docker compose up -d --force-recreate --no-deps mindroom
```

Recreate `opencloud-mcp` after changing its image, `OPENCLOUD_MCP_READ_ONLY` or `OPENCLOUD_MCP_TOOLSETS`. `--force-recreate` is important for changes to MindRoom's generated inline configuration, which a plain `docker compose up -d` does not reliably detect. Revoke the old app token only after the replacement works. Keep `.env`, the generated header value and all real tokens out of the repository; never put real credentials in the committed example files. The previous module's shared Bearer secret, server-side account/token variables, Tika URL and read/download limits are obsolete and should be removed from `.env` when upgrading.

**OpenCloud app authentication.** OpenCloud **9.0.0 and newer** starts `auth-app` itself and accepts app tokens by default. This module therefore neither sets `PROXY_ENABLE_APP_AUTH` nor requires `auth-app` in `START_ADDITIONAL_SERVICES`. For older OpenCloud versions, check that release's documentation: legacy setups may use `PROXY_ENABLE_APP_AUTH=true` and `auth-app` in `START_ADDITIONAL_SERVICES`; do not add them to a current setup.

**Network and file references.** The MCP container is attached to both `opencloud-net` and `mindroom-net`. It has no published port and no Traefik route. MindRoom remains off `opencloud-net` and reaches OpenCloud only through the MCP container. A shared file reference ends with a name plus a permanent link of the form `https://<host>/f/<id>`. The agents' instructions use the model-visible `opencloud_` prefix: call `opencloud_get_item` with `id` set to the **URL-decoded** part after `/f/`, then use the returned space and path with `opencloud_read_file`. `get_item` takes `id` instead of `space` and `path`; `read_file` takes `space` (name or ID) and `path`. The agents may modify, move, share or delete only when the user explicitly requests that action, must then say what they did, must report missing permissions or read failures, and must never invent content.

> [!WARNING]
> **Read all five limits before enabling file access.** The default module exposes read and write tools, and every request acts with the dedicated assistant account's rights.
>
> 1. **(a) Cross-room account rights:** Anyone able to address an assistant in any room acts with the assistant account's rights. With write tools this includes modifying and moving files, deleting them to trash, sharing with people and creating public links in **all spaces where the account is allowed to do so**, even from a room belonging to another space. For operation, set `OPENCLOUD_MCP_READ_ONLY=true` or narrow `OPENCLOUD_MCP_TOOLSETS` to groups without write tools, and give the account the viewer (**Can view**) role wherever writing is unnecessary.
> 2. **(b) Model provider:** Contents read through the MCP tools (including `read_file`) go to the model provider (Anthropic or Mistral) so that it can answer. Do not enable file access for content that must not be disclosed to that provider.
> 3. **(c) Lab status:** The official server calls itself **"Lab status"**: it is intended for testing and evaluation, **not production use**. Features, APIs and behavior may change without notice.
> 4. **(d) Token overhead:** All 57 tools send roughly **55–59 KB of serialized tool definitions, including schemas, with every model request**; the exact size depends on JSON serialization. Selecting fewer groups with `OPENCLOUD_MCP_TOOLSETS` saves tokens.
> 5. **(e) PDF and content search:** The server reads a PDF's **text layer itself, without Tika**. Content search still depends on OpenCloud's full-text search.

### With Monitoring

Enable monitoring capabilities with metrics endpoints using either method:

> **DNS Requirements**: This setup requires DNS entries for the main OpenCloud domain. Configure a DNS A/AAAA record for your domain (e.g., `cloud.example.com`) or use a wildcard DNS entry (`*.example.com`).

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f monitoring/monitoring.yml -f traefik/opencloud.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:monitoring/monitoring.yml:traefik/opencloud.yml
```

This setup includes:
- Metrics endpoints for OpenCloud proxy service (port 9205)
- Metrics endpoints for collaboration service (port 9304)
- Performance monitoring and observability data
- Prometheus-compatible metrics format

Access metrics endpoints:
- OpenCloud metrics: `http://localhost:9205/metrics`
- Collaboration metrics: `http://localhost:9304/metrics`

> **Note**: The monitoring configuration uses an external network `opencloud-net`. You need to create this network manually before starting the services:
> ```bash
> docker network create opencloud-net
> ```

### Behind External Proxy

If you already have a reverse proxy (Nginx, Caddy, etc.), use either method:

> **DNS Requirements**: When using an external proxy, you need to configure your external proxy to handle DNS and SSL termination. Ensure your DNS entries point to your external proxy server, and configure your proxy to forward requests to the exposed OpenCloud ports.

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f weboffice/collabora.yml -f external-proxy/opencloud.yml -f external-proxy/collabora.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:weboffice/collabora.yml:external-proxy/opencloud.yml:external-proxy/collabora.yml
```

This exposes the necessary ports:
- OpenCloud: 9200
- Collabora: 9980

The WOPI server runs inside the OpenCloud process and is served on the OpenCloud port (9200) under the `/wopi` and `/collaboration` paths, so no separate port needs to be exposed for it.

To use Euro Office instead of Collabora behind an external proxy, swap the web office compose files:

```bash
docker compose -f docker-compose.yml -f weboffice/euro-office.yml -f external-proxy/opencloud.yml -f external-proxy/euro-office.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:weboffice/euro-office.yml:external-proxy/opencloud.yml:external-proxy/euro-office.yml
```

This exposes the necessary ports:
- OpenCloud: 9200
- Euro Office: 9900

As with Collabora, the WOPI server is served on the OpenCloud port (9200) under the `/wopi` and `/collaboration` paths and needs no separate port.

> [!WARNING]
> `external-proxy/euro-office.yml` binds the exposed ports to `127.0.0.1` only. If your external proxy runs on a different host, use `external-proxy/euro-office-exposed.yml`, which binds to all interfaces (`0.0.0.0`). Only expose these ports when you know what you are doing.

**Please note:**
If you're using **Nginx Proxy Manager (NPM)**, you **should NOT** activate **"Block Common Exploits"** for the Proxy Host.
Otherwise, the desktop app authentication will return **error 403 Forbidden**.

### ClamAV anti-virus

Enable anti-virus scans for uploaded files.

Using `-f` flags:
```bash
docker compose -f docker-compose.yml -f antivirus/clamav.yml -f traefik/opencloud.yml up -d
```

Or by setting in `.env`:
```
COMPOSE_FILE=docker-compose.yml:antivirus/clamav.yml:traefik/opencloud.yml
```

**Important:** adjust the variable in `.env` to start the antivirus service. Add additional services separated by comma, e.g. `notifications,antivirus`:
```
START_ADDITIONAL_SERVICES="antivirus"
```


## SSL Certificate Support

OpenCloud Compose supports adding SSL certificates for public domains and development environments. This feature enables you to use the "Let's Encrypt ACME challenge" to generate certificates for your public domains as well as using your own certificates.

### Use Let's Encrypt with ACME Challenge

1. **Enable Let's Encrypt**:
   - Set `TRAEFIK_ACME_MAIL` to your email address for the ACME challenge
   - Set `TRAEFIK_SERVICES_TLS_CONFIG="tls.certresolver=letsencrypt"` to use Let's Encrypt (default value)

   ```bash
   # In your .env file
   TRAEFIK_ACME_MAIL=devops@your-domain.tld
   TRAEFIK_SERVICES_TLS_CONFIG="tls.certresolver=letsencrypt"
   ```

### Use Certificates from the `certs/` directory

1. **Place your certificates**:
   - Copy your certificate files (`.crt`, `.pem`, `.key`) to the `certs/` directory
   - The directory structure is flexible - organize as needed for your setup

2. **Configure Traefik dynamic configuration**:
   - Place Traefik dynamic configuration files in `config/traefik/dynamic/`

   Example `config/traefik/dynamic/certs.yml`:
   ```yaml
   tls:
     certificates:
       - certFile: /certs/opencloud.test.crt
         keyFile: /certs/opencloud.test.key
         stores:
           - default
   ```

3. **Configure environment variables**:
   - Set `TRAEFIK_SERVICES_TLS_CONFIG="tls=true"` to use your local certificates
   
     ```bash
     # In your .env file
     TRAEFIK_SERVICES_TLS_CONFIG="tls=true"
     ```

The certificate directory and configuration directories are now available and automatically mounted in the containers:
- `certs/` → `/certs/` (inside the Traefik container)
- `config/traefik/dynamic/` → dynamic configuration loading

> [!TIP]
>
> **Local development or testing with mkcert**
> For local development, you can use `mkcert` to generate self-signed certificates for your local domains. This allows you to test SSL/TLS configurations without needing a public domain or Let's Encrypt. It also brings the advantage that you don't have to accept self-signed certificates in your browser all the time.
> ```bash
> # Install mkcert (if not already installed)
> # macOS: brew install mkcert
> # Linux: apt install mkcert or similar
> # Windows: choco install mkcert or download from GitHub
>   
> # Install the local CA
> mkcert -install
>   
> # Generate certificates for your local domains
> mkcert -cert-file certs/opencloud.test.crt -key-file certs/opencloud.test.key "*.opencloud.test" opencloud.test
> ```

> [!IMPORTANT]
> The contents of the `certs/` directory and configuration directories are ignored by git to prevent accidentally committing sensitive certificate files.

## Configuration

### Environment Variables

The configuration is managed through environment variables in the `.env` file:

- We provide `.env.example` as a template with documentation for all options
- Your personal `.env` file is ignored by git to keep sensitive information private
- This pattern allows everyone to customize their deployment without affecting the repository

Key variables:

| Variable                      | Description                                           | Default                      |
|-------------------------------|-------------------------------------------------------|------------------------------|
| `COMPOSE_FILE`                | Colon-separated list of compose files to use          | (commented out)              |
| `OC_DOMAIN`                   | OpenCloud domain                                      | cloud.opencloud.test         |
| `INITIAL_ADMIN_PASSWORD `     | OpenCloud password for the admin user                 | (no value)                   |
| `OC_DOCKER_TAG`               | OpenCloud image tag                                   | (pinned version)             |
| `OC_CONFIG_DIR`               | Config directory path                                 | (Docker volume)              |
| `OC_DATA_DIR`                 | Data directory path                                   | (Docker volume)              |
| `INSECURE`                    | Skip certificate validation                           | true                         |
| `COLLABORA_DOMAIN`            | Collabora domain                                      | collabora.opencloud.test     |
| `EURO_OFFICE_DOMAIN`          | Euro Office document server domain                    | euro-office.opencloud.test   |
| `EURO_OFFICE_JWT_SECRET`      | JWT secret for Euro Office (change for production!)   | changeme                     |
| `EURO_OFFICE_DOCKER_IMAGE`    | Euro Office Docker image                              | ghcr.io/euro-office/documentserver |
| `EURO_OFFICE_DOCKER_TAG`      | Euro Office Docker tag                                | (pinned digest)              |
| `TIKA_DOCKER_IMAGE`           | Apache Tika Docker image                              | apache/tika                  |
| `TIKA_DOCKER_TAG`             | Apache Tika Docker tag                                | (pinned version)             |
| `TIKA_DOCKER_VARIANT`         | Apache Tika image variant, `full` for the full image  | (base variant)               |
| `IMAGOR_DOCKER_IMAGE`         | imagor Docker image                                   | shumc/imagor                 |
| `IMAGOR_DOCKER_TAG`           | imagor Docker tag                                     | (pinned version)             |
| `KEYCLOAK_DOMAIN`             | Keycloak domain                                       | keycloak.opencloud.test      |
| `KEYCLOAK_ADMIN`              | Keycloak admin username                               | kcadmin                      |
| `KEYCLOAK_ADMIN_PASSWORD`     | Keycloak admin password                               | admin                        |
| `LDAP_BIND_PASSWORD`          | LDAP password for the bind user                       | admin                        |
| `KC_DB_USERNAME`              | Database user for keycloak                            | keycloak                     |
| `KC_DB_PASSWORD`              | Database password for keycloak                        | keycloak                     |
| `TRAEFIK_ACME_MAIL`           | Email Address for the Let's Encrypt ACME challenge    | example@example.org          |
| `TRAEFIK_SERVICES_TLS_CONFIG` | Tell traefik and the services which TLS config to use | tls.certresolver=letsencrypt |
| `TRAEFIK_CERTS_DIR`           | Directory for custom certificates.                    | ./certs                      |

See `.env.example` for all available options and their documentation.

### Admin Password Configuration

The `INITIAL_ADMIN_PASSWORD` environment variable is **required** for OpenCloud to work properly:

- **Only needed when using the built-in LDAP server (idm)**
- **Must be set before the first start of OpenCloud. Changes in the ENV variable after the first startup will be ignored.**
- If not set, OpenCloud will not work properly and the container will keep restarting
- After first initialization, the admin password can only be changed via:
  - OpenCloud User Settings UI
  - OpenCloud CLI

For external LDAP servers, the admin password is managed by the LDAP server itself.

**Important**: Set this variable in your `.env` file before starting OpenCloud for the first time:
```
INITIAL_ADMIN_PASSWORD=your-secure-password-here
```

For more details, see the [OpenCloud documentation](https://docs.opencloud.eu/docs/admin/resources/common-issues#-change-admin-password-set-in-env).

### Persistent Storage

For production, configure persistent storage:

```
OC_CONFIG_DIR=/path/to/opencloud/config
OC_DATA_DIR=/path/to/opencloud/data
```

Ensure proper permissions:
```bash
mkdir -p /path/to/opencloud/{config,data}
chown -R 1000:1000 /path/to/opencloud
```

### Compose File Structure

This repository uses a modular approach with multiple compose files:

- `docker-compose.yml` - Core OpenCloud service
- `weboffice/` - Web office integrations (Collabora Online)
- `storage/` - Storage backend configurations (decomposeds3)
- `search/` - Search and content analysis services (Apache Tika)
- `thumbnails/` - Preview generator (imagor)
- `monitoring/` - Monitoring and metrics configurations
- `idm/` - Identity management configurations (Keycloak & LDAP)
- `traefik/` - Traefik reverse proxy configurations
- `external-proxy/` - Configuration for external reverse proxies
- `radicale/` - Radicale configuration
- `yjs/` - Yjs server configuration (collaborative editing)
- `matrix/` - Matrix chat (Tuwunel homeserver and Element Web, optional MindRoom AI agents and official OpenCloud read/write access through MCP)
- `ai/` - AI assistant with Mistral for the typst-editor and Euro Office (see [ai/README.md](ai/README.md))
- `config/` - Configuration files for OpenCloud, Keycloak, and LDAP

## Advanced Usage

### Understanding the COMPOSE_FILE Variable

The `COMPOSE_FILE` environment variable is a powerful way to manage complex Docker Compose deployments:

- It uses colons (`:`) as separators between files (configurable with `COMPOSE_PATH_SEPARATOR`)
- Files are processed in order, with later files overriding settings from earlier ones
- It allows you to run just `docker compose up -d` without specifying `-f` flags
- Perfect for automation, CI/CD pipelines, and consistent deployments

Example configurations:

Production with Collabora:
```
COMPOSE_FILE=docker-compose.yml:weboffice/collabora.yml:traefik/opencloud.yml:traefik/collabora.yml
```

Production with Keycloak and LDAP:
```
COMPOSE_FILE=docker-compose.yml:idm/ldap-keycloak.yml:traefik/opencloud.yml:traefik/ldap-keycloak.yml
```

Production with both Collabora and Keycloak/LDAP:
```
COMPOSE_FILE=docker-compose.yml:weboffice/collabora.yml:idm/ldap-keycloak.yml:traefik/opencloud.yml:traefik/collabora.yml:traefik/ldap-keycloak.yml
```

Production with monitoring:
```
COMPOSE_FILE=docker-compose.yml:monitoring/monitoring.yml:traefik/opencloud.yml
```

### Automation and GitOps

For automated deployments, using the `COMPOSE_FILE` variable in `.env` is recommended:

```
COMPOSE_FILE=docker-compose.yml:weboffice/collabora.yml:traefik/opencloud.yml:traefik/collabora.yml
```

This allows tools like Ansible or CI/CD pipelines to deploy the stack without modifying the compose files.

### Custom compose file overrides

You can create custom compose files to override specific settings after creating a `custom` directory:
```bash
mkdir -p custom
```

Then create a `docker-compose.override.yml` file in the `custom` directory with your overrides.

This folder is ignored by git, allowing you to customize your deployment without affecting the repository. This can be useful in scenarios like portainer where the git repository is configured as a stack.

You can for example add custom labels to the OpenCloud service:

```yaml
services:
  opencloud:
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.opencloud.rule=Host(`cloud.opencloud.test`)"
      - "traefik.http.services.opencloud.loadbalancer.server.port=80"
      - "traefik.http.routers.opencloud.tls.certresolver=my-resolver"
```

## Troubleshooting

### Common Issues

- **SSL Certificate Errors**: For local development, accept self-signed certificates by visiting each domain directly in your browser.
- **Port Conflicts**: If you have services already using ports 80/443, use the external proxy configuration.
- **Permission Issues**: Ensure data and config directories have proper permissions (owned by user/group 1000).

### Logs

View logs with:
```bash
docker compose logs -f
```

For specific service logs:
```bash
docker compose logs -f opencloud
```

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

This project is licensed under the GNU General Public License v3 (GPLv3).
