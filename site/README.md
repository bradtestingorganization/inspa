# The inspa website and docs

Published to GitHub Pages at <https://bradtestingorganization.github.io/inspa/> by `.github/workflows/site.yml`, on every push to `main` that changes this folder or `brand`.

```sh
cd site
npm ci
npm run dev      # http://127.0.0.1:4321/inspa/, builds again when a file changes
npm run build    # writes dist/ and fails on a broken link, picture or film
```

This folder is not one of the repo's npm workspaces: it has its own small `package-lock.json`, so building the site never installs the app.

| Path | What |
| --- | --- |
| `docs/*.md` | One file per docs page. Add a new one to `SECTIONS` in `build.mjs` |
| `src/home.html`, `home.css`, `home.js` | The home page: a first screen with how to get inspa, then a box with a canvas that scrolling flies over |
| `src/logos` | The framework and AI logos, from Simple Icons (CC0) and LobeHub Icons (MIT). Add one to `LOGOS` in `build.mjs` |
| `shop` | Pollen, the flower shop that runs in the home page, with the bridge that edits it |
| `src/site.css` | The styles every page shares. Colors, type and motion follow `brand/README.md` and the master doc |
| `media` | Films and screenshots of the real app |

In a docs page, `[[⌘K]]` is a key, `![words](app-library)` is `media/app-library.webp` and `![words](film:hand)` is the film `media/hand.mp4`, with `hand-small.mp4` for phones and `hand.webp` as its still.

Screenshots are taken at double density and show at half their pixel size. The films are the real app; the AI's replies in them were prepared in advance, and the home page says so.

Some messages in the app link to `inspa.app/docs/<page>.html`. Keep the file names here the same, so those links work once that address points at this site.
