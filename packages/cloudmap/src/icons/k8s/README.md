# Kubernetes Icons Set (vendored)

Unmodified SVG files from the Kubernetes community repository,
<https://github.com/kubernetes/community/tree/main/icons>, directories
`icons/svg/resources/unlabeled` and `icons/svg/infrastructure_components/unlabeled`,
pinned to the commit recorded in `manifest.json` (also `K8S_COMMUNITY_COMMIT` in
`../picks.ts`). `manifest.json` carries the SHA-256 of every file; the generator
refuses to run when a file differs from its checksum.

Licence: the set is offered under a choice of Apache-2.0 or CC-BY-4.0; this
package uses the **Apache-2.0** option (`LICENSE` in this directory is the
upstream licence text, attribution is in the repository `NOTICE`). The
Kubernetes logo is a registered trademark of The Linux Foundation.

The files are never edited. `scripts/gen-icons.mts` reads them, strips editor
metadata (Inkscape/Sodipodi attributes, RDF metadata, empty `<defs>`, `id`s,
wrapping `<a>` elements, font properties) and rounds coordinates to four
decimals to produce the `<symbol>` bodies in `../tier1.generated.ts`. To refresh
the set: bump `K8S_COMMUNITY_COMMIT`, then
`pnpm --filter @mihari/cloudmap run gen:icons -- --fetch-k8s`.
