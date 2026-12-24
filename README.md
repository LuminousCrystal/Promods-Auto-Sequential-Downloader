# ProMods Auto Sequential Downloader
[![Install from Greasy Fork](https://img.shields.io/badge/Install-Greasy%20Fork-670000?style=for-the-badge&logo=tampermonkey)](https://greasyfork.org/en/scripts/612704-promods-auto-sequential-downloader)

An unofficial userscript that downloads multipart ProMods files one at a time, waiting out the cooldown between parts. It does **not** bypass the site's download limits.

## Features

- Queue a range of parts from one package (Europe, Maghreb or The Great Steppe)
- Checks the download page before counting a part as requested
- Retries after a cooldown page, and stops if the response isn’t recognized

## Requirements

[Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/) (recommended). Greasemonkey 4+ is not supported.

## Installation
### Option A:
1. Install a userscript manager.
2. Open `promods-auto-sequential-downloader.user.js` in this repository and click **Raw**.
3. Confirm the installation.
### Option B:
1. Install a userscript manager. 
2. Install from [Greasyfork](https://greasyfork.org/en/scripts/612704-promods-auto-sequential-downloader)

## Usage

1. Open a ProMods download list with at least two parts.
2. Click **Download Queue**.
3. Choose the first and last part, then click **Start**.
4. Leave the browser open and the computer awake.

## Credits

Based on [ProMods Download Queue](https://github.com/DexfromAntarctica/promods-download-queue) by DexfromAntarctica.

Not affiliated with or endorsed by ProMods.

## License

[MIT](LICENSE).
