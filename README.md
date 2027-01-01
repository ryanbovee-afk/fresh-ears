# Fresh Ears

Music reaction videos, ranked so small channels get a fair shot.

A static site: `index.html`, `app.js`, `styles.css`, a data index `data/catalog.json`, one file per artist in `data/artists/` and one per reactor in `data/reactors/`. A page downloads only the files it needs.
Videos are embedded from YouTube and never rehosted. The catalog is written by a separate
private pipeline and contains only videos that a person or its classifiers approved. `admin.html` is the approval
queue; it holds no secrets and asks for an access token to reach the private data.

The ranking is in `app.js` under "fair-shot ranking" and is explained on the site's
"How ranking works" page.
