# Playground — drop a file, get a diagram

A single static page. Drop a `terraform.tfstate`, a `terraform show -json` plan or a
`cloudmap.blueprint/v1` document and you get the diagram, the redaction report and an
SVG you can save. **The file never leaves the browser** — there is no upload endpoint,
because there is no server: the page is HTML, CSS and JavaScript served from one origin.

## Why every byte is self-hosted

`../docs/egress.md` states publicly that the engine makes no outbound call and that an
exported SVG carries "no remote reference of any kind". A CDN font, a jsDelivr script or
an analytics beacon on this page would make an already-published document false. So:

- no webfont — the system stack, resolved by the reader's own OS;
- no third-party script, no tag manager, no beacon;
- icons come from the engine's inlined `<symbol>` sprite, never a sprite URL;
- `playground/tests/drop.spec.ts` records every request the page makes and fails the
  build if one of them leaves the origin.

No COOP/COEP headers are configured, and none are needed: elkjs is GWT-compiled
JavaScript talking over `postMessage`, never `SharedArrayBuffer`. That is exactly why a
header-less host such as GitHub Pages works.

## What loads when

| Moment | Bytes |
|---|---|
| First paint | `index.html`, the stylesheet and `main.ts` — drop wiring and nothing else |
| First drop | the engine chunk (importers, layout pipeline, SVG writer) and the elkjs layout worker |
| "Open as blueprint", or dropping a `.blueprint.json` | the blueprint chunk: seeding, validation and the authored-geometry translation |

The elkjs bundle is over 1 MB before gzip. It is fetched when the worker starts, which is
after a file exists — a stranger who only reads the page never downloads it.

## Running it

```bash
pnpm -r build              # the engine: the playground imports packages/cloudmap/dist
pnpm run playground:dev    # http://localhost:5173
pnpm run playground:build  # playground/dist, what CI publishes to Pages
pnpm run playground:test   # the browser suite (needs: pnpm exec playwright install chromium)
```

The playground imports the engine's **build output**, not `src`. An alias to the sources
would let a broken build render here anyway, and the point of this page is that it is one
more consumer of the artefact `pnpm -r build` produces.

## The tests are the deliverable

`tests/drop.spec.ts` drops the real fixtures into a real Chromium and asserts an SVG
appears, that the redaction count is exact, that elkjs is absent from the first paint and
that nothing is uploaded. `tests/inline-runner.spec.ts` covers the bundler-less
`createInlineWebRunner` — loaded straight off a static server with no Vite in the page,
which is the only way to know that wiring still works.
