# panel/web/

The source of `panel/app.js`. **`panel/app.js` is generated from `src/*.js`**; do not edit it by hand.

```bash
python3 tools/build_web.py          # rewrite panel/app.js from panel/web/src/*.js
python3 tools/build_web.py --check  # CI: fails when panel/app.js is stale
```

The files are joined in file-name order, byte for byte, so the panel still embeds and serves the
single file `panel/app.js` (`go:embed` in `panel/core_off.go`). The page is one classic script, so
a `const`/`function` in one file is visible from the files after it: keep the order, and name a
new file with the next number. Each file starts at a section of the old file; the section's
comment is its first line.
