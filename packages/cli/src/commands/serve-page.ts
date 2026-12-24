// SPDX-License-Identifier: MIT

/**
 * The two documents `cloudmap serve` answers `/` with, and the one module the
 * interactive one loads.
 *
 * Both inline the SVG and the stylesheet, so a page makes no request off this machine.
 * The interactive document adds exactly one `<script type="module">`; the `--static`
 * document adds none and stays byte-self-contained. Group By is the one control that
 * needs a fresh layout rather than a repaint, so it is rendered only when the server
 * has the snapshot in hand and can answer {@link RELAYOUT_PATH} — a scene document no
 * longer carries the resources a regrouping would need.
 */
import { KNOWN_GROUP_KEYS } from '@mihari/cloudmap';
import { escapeLabel } from '@mihari/cloudmap/render';

/** Route prefix of every JavaScript module the page loads; nothing else is served under it. */
export const ASSET_PREFIX = '/_cloudmap/';
/** The one module the document references, which mounts the viewer on the inline SVG. */
export const MOUNT_PATH = `${ASSET_PREFIX}mount.js`;
/** Loopback route the Group By control posts to; the Node runner lays the snapshot out again. */
export const RELAYOUT_PATH = '/relayout';
/** `id` of the Group By control, wired by the mount module. */
export const GROUP_BY_CONTROL_ID = 'cm-groupby';

/** What the mount module is allowed to wire up. */
export interface MountOptions {
  /** `true` when the server answers {@link RELAYOUT_PATH} and Group By can be offered. */
  readonly relayout: boolean;
}

/** Wires the Group By control onto the loopback route; empty when the server cannot regroup. */
const groupByScript = (): readonly string[] => [
  `  const grouping = document.getElementById(${JSON.stringify(GROUP_BY_CONTROL_ID)});`,
  '  grouping?.addEventListener("change", () => {',
  '    const key = grouping.value === "" ? null : grouping.value;',
  '    say("laying out again…");',
  '    viewer.groupBy(key).then((result) => {',
  '      say(result.applied ? "grouped by " + (key ?? "containment") : "");',
  '      if (result.applied) viewer.fitToView();',
  '    }).catch((error) => { say(String(error && error.message ? error.message : error)); });',
  '  });',
];

/** The `relayout` function the viewer is created with: one POST to the loopback route. */
const relayoutScript = (): readonly string[] => [
  '  const relayout = async (request) => {',
  `    const answer = await fetch(${JSON.stringify(RELAYOUT_PATH)}, {`,
  '      method: "POST",',
  '      headers: { "content-type": "application/json" },',
  '      body: JSON.stringify({ groupBy: request.key }),',
  '      signal: request.signal',
  '    });',
  '    if (!answer.ok) throw new Error("relayout failed with " + answer.status);',
  '    return (await answer.json()).scene;',
  '  };',
];

/**
 * The module that mounts the viewer on the inline SVG and wires the toolbar. A module
 * rather than an inline script, so `script-src 'self'` can stay strict: an inline script
 * would need a hash or `unsafe-inline` to run at all.
 *
 * @param entry - Route of the `./view` entry, from `collectModules`.
 * @param options - Whether the server can answer a re-layout.
 */
export const mountScript = (entry: string, options: MountOptions): string =>
  [
    `import { createViewer } from ${JSON.stringify(entry)};`,
    'const stage = document.getElementById("cm-stage");',
    'const svg = stage === null ? null : stage.querySelector("svg");',
    'const status = document.getElementById("cm-status");',
    'const say = (text) => { if (status !== null) status.textContent = text; };',
    'if (stage !== null && svg !== null) {',
    '  const markup = new XMLSerializer().serializeToString(svg);', '  svg.remove();',
    ...(options.relayout ? relayoutScript() : []),
    '  const viewer = createViewer(stage, markup, {',
    ...(options.relayout ? ['    relayout,'] : []),
    '    onHover: (event) => say(event.resourceId === null ? "" : event.resourceId),',
    '    onSelect: (event) => say(event.resourceId === null ? "" : "selected " + event.resourceId)',
    '  });', '  viewer.fitToView();',
    '  const search = document.getElementById("cm-search");',
    '  search?.addEventListener("input", () => {',
    '    const found = viewer.searchAndDim(search.value);',
    '    say(found.query === "" ? "" : found.matched.length + " of " + found.total + " nodes match");',
    '  });',
    ...(options.relayout ? groupByScript() : []),
    '  const actions = { in: () => viewer.zoomBy(1.25), out: () => viewer.zoomBy(0.8), fit: () => viewer.fitToView(), reset: () => viewer.resetZoom() };',
    '  for (const button of document.querySelectorAll("[data-cm]")) {',
    '    button.addEventListener("click", () => { actions[button.getAttribute("data-cm")]?.(); });',
    '  }', '  say("drag to pan, scroll to zoom");', '}', '',
  ].join('\n');

/** Content of the page. */
export interface ViewerPage {
  readonly title: string;
  readonly svg: string;
  /** Route of the mount module; omitted for the script-free `--static` document. */
  readonly mount?: string | undefined;
  /** `true` when the server can regroup, which is the only case the control is drawn in. */
  readonly groupBy?: boolean | undefined;
}

const STATIC_STYLE = [
  ':root { color-scheme: light dark; }',
  'body { margin: 0; background: Canvas; color: CanvasText; font-family: system-ui, sans-serif; }',
  'header { padding: 8px 12px; font-size: 13px; border-bottom: 1px solid rgba(128,128,128,.35); }',
  'main { overflow: auto; padding: 12px; }',
  'svg { max-width: 100%; height: auto; }',
];

const INTERACTIVE_STYLE = [
  ':root { color-scheme: light dark; }',
  'body { margin: 0; height: 100vh; display: flex; flex-direction: column; background: Canvas; color: CanvasText; font-family: system-ui, sans-serif; }',
  'header { display: flex; gap: 8px; align-items: baseline; padding: 8px 12px; font-size: 13px; border-bottom: 1px solid rgba(128,128,128,.35); }',
  'header .spacer { flex: 1; } header strong { max-width: 40ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  'input, button, select { font: inherit; font-size: 12px; padding: 2px 8px; color: inherit; background: transparent; border: 1px solid rgba(128,128,128,.5); border-radius: 4px; }',
  'button { cursor: pointer; }',
  'main { flex: 1; min-height: 0; }',
  '#cm-status { opacity: .65; font-variant-numeric: tabular-nums; }',
];

const TAIL = ['</body>', '</html>'];

/** Everything above `<body>`; identical in both documents but for the stylesheet. */
const head = (title: string, style: readonly string[]): readonly string[] => [
  '<!doctype html>', '<html lang="en">', '<head>', '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="referrer" content="no-referrer">',
  `<title>${escapeLabel(title)}</title>`,
  '<style>', ...style, '</style>', '</head>', '<body>',
];

/** The Group By control, drawn only when the server can answer a re-layout. */
const groupBySelect = (): string =>
  [
    `<select id="${GROUP_BY_CONTROL_ID}" aria-label="Group by">`,
    '<option value="">No grouping</option>',
    ...KNOWN_GROUP_KEYS.map((key) => `<option value="${escapeLabel(key)}">${escapeLabel(key)}</option>`),
    '</select>',
  ].join('');

/** Controls the mount module wires up, by `id` and by `data-cm`. */
const toolbar = (withGroupBy: boolean): string =>
  [
    withGroupBy ? groupBySelect() : '',
    '<input id="cm-search" type="search" placeholder="Search and dim" aria-label="Search and dim">',
    '<button data-cm="in" title="Zoom in">+</button><button data-cm="out" title="Zoom out">-</button>',
    '<button data-cm="fit">Fit</button><button data-cm="reset">Reset</button>',
    '<span class="spacer"></span><span id="cm-status"></span><code>/scene.json</code>',
  ].join('');

/** The script-free document: inline SVG, inline style, no script, no fetch. */
const staticPage = ({ title, svg }: ViewerPage): string =>
  [
    ...head(title, STATIC_STYLE),
    `<header>${escapeLabel(title)} — scene at <code>/scene.json</code></header>`,
    '<main>', svg, '</main>', ...TAIL,
  ].join('\n');

/** The interactive document: the same inline SVG, plus the one module that mounts the viewer. */
const interactivePage = ({ title, svg, mount, groupBy }: ViewerPage & { readonly mount: string }): string =>
  [
    ...head(title, INTERACTIVE_STYLE),
    `<header><strong>${escapeLabel(title)}</strong>${toolbar(groupBy === true)}</header>`,
    '<main id="cm-stage">', svg, '</main>',
    `<script type="module" src="${mount}"></script>`,
    ...TAIL,
  ].join('\n');

/**
 * The viewer page.
 *
 * @param page - Title, inline SVG and, for the interactive document, the mount route.
 */
export const viewerPage = (page: ViewerPage): string =>
  page.mount === undefined ? staticPage(page) : interactivePage({ ...page, mount: page.mount });
