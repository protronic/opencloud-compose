# IMApi web extension

OpenCloud web extension for [IMApi](https://github.com/protronic/IMApi), the product image
conversion service (ImageMagick). It needs the `imapi` backend container
(`imapi/imapi.yml` in this repository) and lives directly in this repository (no submodule).

## What it does

- **Right-click → „Bild(er) konvertieren“** on one or more images (also as batch action for a
  selection): a dialog with the conversion presets (web, thumb, 100x100, 200x200, 2000x2000,
  max, …), the languages, the image text and the output folder. IMApi reads the originals
  from OpenCloud and writes the results next to them, by default into
  `konvertiert/<Sprache>/<Preset>/<Name>.<Format>`.
- **App „Bildtexte“** (app menu): list, search, create, edit and delete the texts that are
  rendered into the images, per Artikelnummer and language. When all selected images belong
  to one article, the texts can also be edited (and saved) directly in the conversion dialog.

File names follow the former IMApi convention `{Artikelnummer}[_{Index}][_{Sprache}].{ext}`,
e.g. `1017000034.png`, `1017000034_1.png`, `1017000034_EN.png`. A language suffix limits the
conversion to that language; images without one are converted for all languages of the
selected presets. Other file names are converted as well, just without stored texts.

## How it talks to IMApi

The extension calls `https://<OC_DOMAIN>/imapi/api/...` with the access token of the logged
in user. The OpenCloud proxy authenticates the request and forwards it to the `imapi`
container (route in `config/opencloud/proxy.yaml`). IMApi checks the token against OpenCloud
and reads/writes the images over WebDAV with that same token - every access happens with
the user's own permissions.

A different backend URL can be set in `config/opencloud/apps.yaml`:

```yaml
imapi:
  config:
    backendUrl: https://imapi.example.com/imapi
```

## Build

Part of the normal build of this repository: add `imapi` to `OC_WEB_APPS` and run
`./web-app-submodules/build-web-extensions.sh` (see `../README.md`). For development:

```bash
pnpm install
pnpm build          # dist/web
pnpm check:types
```
