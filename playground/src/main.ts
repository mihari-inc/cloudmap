// SPDX-License-Identifier: MIT

/**
 * The playground's first paint: drop wiring, status line, nothing else.
 *
 * Everything that costs bytes — the importers, the layout pipeline, the SVG writer,
 * the elkjs worker, the blueprint translator — is behind a dynamic `import()`, so the
 * page a stranger lands on is this file and a stylesheet. The engine arrives on the
 * first drop; elkjs arrives with the worker the layout starts.
 *
 * No `fetch`, no `XMLHttpRequest`, no beacon: the promise on the page ("the file never
 * leaves your browser") is only worth making if the code makes it impossible to break.
 */
import './style.css';

import type { Analysis } from './engine.js';

const byId = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`the page is missing #${id}`);
  return element as T;
};

const dropzone = byId<HTMLFormElement>('dropzone');
const fileInput = byId<HTMLInputElement>('file');
const statusLine = byId<HTMLParagraphElement>('status');
const redactions = byId<HTMLElement>('redactions');
const result = byId<HTMLElement>('result');
const diagram = byId<HTMLElement>('diagram');
const authoring = byId<HTMLElement>('authoring');
const editor = byId<HTMLTextAreaElement>('editor');
const downloadButton = byId<HTMLButtonElement>('download');
const blueprintButton = byId<HTMLButtonElement>('blueprint');
const redrawButton = byId<HTMLButtonElement>('redraw');
const saveBlueprintButton = byId<HTMLButtonElement>('save-blueprint');

const setStatus = (text: string, tone: 'info' | 'error' = 'info'): void => {
  statusLine.textContent = text;
  statusLine.dataset['tone'] = tone;
};

const plural = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/** The sentence the whole page exists to show, and the evidence under it. */
const showRedactions = (analysis: Analysis): void => {
  const headline = redactions.querySelector<HTMLElement>('[data-testid="redaction-headline"]');
  const list = redactions.querySelector<HTMLUListElement>('[data-testid="redaction-list"]');
  const aside = redactions.querySelector<HTMLElement>('[data-testid="redaction-aside"]');
  if (headline === null || list === null || aside === null) throw new Error('the redaction panel is missing its parts');

  if (analysis.secrets.length === 0) {
    redactions.hidden = true;
    return;
  }

  headline.textContent = `${plural(analysis.secrets.length, 'secret', 'secrets')} redacted, in your browser. Nothing was uploaded.`;
  list.replaceChildren(
    ...analysis.secrets.map((redaction) => {
      const item = document.createElement('li');
      // The path names keys and indexes only — never the value it replaced.
      item.textContent = `${redaction.path === '' ? '(root)' : redaction.path} — ${redaction.reason} / ${redaction.rule}`;
      return item;
    }),
  );

  const dropped = analysis.redactions.length - analysis.secrets.length;
  aside.textContent =
    dropped === 0
      ? 'Paths only: the scrubber never records the value it removed.'
      : `${plural(dropped, 'other attribute', 'other attributes')} were left behind by the raw allowlist — not secrets, just fields a diagram has no use for.`;
  redactions.hidden = false;
};

/** Hands the viewer the bytes that are already in the tab. A Blob URL needs no server. */
const save = (contents: string, mediaType: string, filename: string): void => {
  const url = URL.createObjectURL(new Blob([contents], { type: mediaType }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
};

/** Held so "Download SVG" and "Open as blueprint" act on what is on screen. */
let current: Analysis | undefined;
let currentName = 'cloudmap';

const show = (analysis: Analysis, name: string): void => {
  current = analysis;
  // "aws-estate.tfstate.json" and "estate.blueprint.json" both become "aws-estate" / "estate".
  currentName = name.replace(/\.(blueprint|tfstate|tfplan)?\.?(json|tfstate)$/iu, '') || 'cloudmap';
  diagram.innerHTML = analysis.svg;
  authoring.hidden = true;
  result.hidden = false;
  blueprintButton.disabled = analysis.kind !== 'terraform' && analysis.kind !== 'snapshot';
  showRedactions(analysis);
  setStatus(`${plural(analysis.nodeCount, 'resource', 'resources')} drawn from ${name}. Still nothing uploaded.`);
};

const handleFile = async (file: File): Promise<void> => {
  setStatus(`Reading ${file.name} — in this tab, not on a server…`);
  redactions.hidden = true;
  try {
    const text = await file.text();
    const { analyse } = await import('./engine.js');
    show(await analyse(text), file.name);
  } catch (cause: unknown) {
    result.hidden = true;
    setStatus(cause instanceof Error ? cause.message : 'That file could not be read.', 'error');
  }
};

const firstFile = (list: FileList | null | undefined): File | undefined => (list === null || list === undefined ? undefined : list[0]);

dropzone.addEventListener('submit', (event) => {
  event.preventDefault();
});

fileInput.addEventListener('change', () => {
  const file = firstFile(fileInput.files);
  if (file !== undefined) void handleFile(file);
});

for (const type of ['dragenter', 'dragover'] as const) {
  dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    dropzone.dataset['hover'] = 'true';
  });
}

for (const type of ['dragleave', 'dragend'] as const) {
  dropzone.addEventListener(type, () => {
    delete dropzone.dataset['hover'];
  });
}

dropzone.addEventListener('drop', (event) => {
  event.preventDefault();
  delete dropzone.dataset['hover'];
  const file = firstFile(event.dataTransfer?.files);
  if (file === undefined) setStatus('That drop carried no file.', 'error');
  else void handleFile(file);
});

downloadButton.addEventListener('click', () => {
  if (current !== undefined) save(current.svg, 'image/svg+xml', `${currentName}.svg`);
});

saveBlueprintButton.addEventListener('click', () => {
  if (editor.value.length > 0) save(editor.value, 'application/json', `${currentName}.blueprint.json`);
});

/**
 * The edit loop. A blueprint's geometry is total, so redrawing an edited document moves
 * exactly what the author moved - there is no layout pass to undo the edit, which is the
 * whole difference between an authored canvas and an observation.
 */
redrawButton.addEventListener('click', () => {
  void (async () => {
    const edited = editor.value;
    try {
      const { analyse } = await import('./engine.js');
      const analysis = await analyse(edited);
      show(analysis, `${currentName}.blueprint.json`);
      editor.value = edited;
      authoring.hidden = false;
    } catch (cause: unknown) {
      setStatus(cause instanceof Error ? cause.message : 'That blueprint could not be drawn.', 'error');
    }
  })();
});

blueprintButton.addEventListener('click', () => {
  void (async () => {
    const analysis = current;
    if (analysis?.snapshot === undefined || analysis.positions === undefined) return;
    setStatus('Seeding an authored blueprint from what is on screen…');
    try {
      const { seedFrom } = await import('./blueprint.js');
      const doc = await seedFrom(analysis.snapshot, analysis.positions, currentName);
      editor.value = JSON.stringify(doc, null, 2);
      authoring.hidden = false;
      setStatus(`Blueprint ${doc.id} seeded with ${plural(doc.resources.length, 'resource', 'resources')}. Edit it, or save it as .blueprint.json.`);
    } catch (cause: unknown) {
      setStatus(cause instanceof Error ? cause.message : 'That snapshot could not be seeded.', 'error');
    }
  })();
});

setStatus('Waiting for a file. Nothing is uploaded — this page has no server to upload to.');
