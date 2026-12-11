# hashem.sh and panel/app.js are generated from parts, and still committed as one file

`hashem.sh` (12.7k lines) is joined from `lib/*.sh` and `panel/app.js` (14.4k lines) from `panel/web/src/*.js` by `tools/build_sh.py` and `tools/build_web.py`, byte for byte. The joined files stay committed at their old paths because `install.sh` and every updater fetch `hashem.sh` from `main` or a release, and the panel embeds `app.js` with `go:embed`; splitting those into several fetched files, or a build step on the server, would change what a running server downloads. CI fails when a generated file is stale.

## Considered Options

- **Real modules for the shell and the page (several files fetched and sourced, ES modules served separately):** rejected, because it changes the update path and the cache behaviour of every installed server for no gain a reader of the source would see.
- **Leave the two files whole:** rejected, because they are the two most edited files and the least navigable.
