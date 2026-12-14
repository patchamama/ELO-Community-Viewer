# ELO Community Viewer

A static page that reads a GitHub repository full of Markdown and shows it like the local Community browser:
sections, threads with their replies and comments, the code in them with colours, and its FAQs when the repository
carries them.

It is published on GitHub Pages, so there is no server: everything goes through the GitHub API with **your** token.

- **Page**: https://patchamama.github.io/ELO-Community-Viewer/
- **Default data repository**: `patchamama/ELO-Community` (private)
- **Token**: a fine-grained token with *Contents: Read* on that repository, or a classic one with `repo`.

The token is kept in `sessionStorage`, that is, in that tab only. It is never put in a URL, never written to the page
and never sent anywhere but `api.github.com` (and the search server you configure yourself).

## Full text search

GitHub code search **only indexes public repositories**. Measured with a token that has `repo` scope: it answers 179
hits for `the` in a public repository and 0 for every query in a private one, including a 20 KB private repository, so
no token makes private code searchable. The page adapts:

1. **By title** — always available. It is built from the directory names of the repository, which carry the id and a
   slug of the title (`254772-action-definitions-creating-folder-structures…`), so it costs one request per section and
   no per-file request.
2. **Public repository** — full text is searched with GitHub code search (`/search/code`, 10 requests a minute) and the
   matches are opened here.
3. **Private repository** — full text needs a search server of your own, set with **Search API** in the header. It must
   answer like the RAG backend (`POST /api/retrieve` with `{ queries: […] }`) or like Elasticsearch
   (`POST /_search` with a `query_string`), and return the paths of the Markdown files. The paths are then opened in
   this viewer, so the text always comes from the repository.

When a search server is set it is used for both public and private repositories.

The same contract is implemented by the local tooling in `elo-community-rag` (`/api/retrieve` on port 5100, or the
Elasticsearch index behind it), so pointing it at that server gives full text search here.

## What needs to be in the data repository

```
<owner>/<repo>
  <section>/<id>-<slug>/thread.md        one article per folder, with its front matter
  <section>/<id>-<slug>/metadata.json    (not read here, but harmless)
  <section>/<id>-<slug>/images/*.png     shown, fetched with your token
  .faq/<section>/<file>.md               optional: the FAQs written by the RAG tooling
```

`patchamama/ELO-Community` carries the sections and the threads. It does **not** carry `.faq` or `.quiz`: those live in
`data/community/.faq` and `.quiz` on the machine that runs the RAG, and are not committed. Commit them to the data
repository and the FAQs page shows them; until then it says so instead of showing an empty page.

## Limits that are by design

- The recursive git tree of a repository this size is truncated by GitHub (51 870 entries of the 100 000+ here), so the
  page never depends on it: it walks one section at a time (`git/trees/<sha>`), which is complete.
- A section lists the first 80 threads and filters by title; the rest are reachable through search.
- Images are fetched one by one and shown from a blob; a thread with many images costs as many requests.

## Running it locally

Any static server works, for example:

```
python3 -m http.server 8899
```

and open <http://127.0.0.1:8899/>. `api.github.com` must be reachable; a `file://` page will not work.
