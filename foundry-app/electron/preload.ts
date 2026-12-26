/**
 * preload — the whole surface the renderer is allowed to touch.
 *
 * `window.foundry`, and nothing else. The renderer has no Node, no `require`,
 * no filesystem: it names a path and main decides whether that path is a thing
 * this app will open. The interface itself lives in shared/api.ts so the
 * renderer is typed against the same declaration this implements.
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';

import type { FoundryApi, MenuAction } from '@owen/foundry-core/shared/api';
import type { CrucibleCoordinationState } from '@owen/foundry-core/shared/coordinate-wire';
import type { CrucibleInstallEvent } from '@owen/foundry-core/shared/crucible-install-wire';
import type { RepairState } from '@owen/foundry-core/shared/crucible-repair-wire';
import type { HostOffers, HostStatus } from '@owen/foundry-core/shared/host-ops';
import type { CruciblePullProgress } from '@owen/foundry-core/shared/model-wire';
import type { AskProgress } from '@owen/foundry-core/shared/ask';
import type { SuggestProgress } from '@owen/foundry-core/shared/category-suggestions';
import type {
  AppQuestion,
  Asked,
  CaptureIntakeProgress,
  CloseAnswer,
  HostNodes,
  Job,
  PageReaderProgress,
  QuestionAnswer,
  ReReadAnswer,
  ServerStatus,
  UnappliedAnswer,
} from '@owen/foundry-core/shared/types';

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const wrapped = (_event: unknown, value: T): void => listener(value);
  ipcRenderer.on(channel, wrapped);
  return () => { ipcRenderer.removeListener(channel, wrapped); };
}

/**
 * The card that draws this app's questions, once the renderer has one.
 *
 * NULL UNTIL THE APP STARTS, and null forever in a renderer that has no card to
 * register (`ng serve` in a plain browser reaches none of this, but a window
 * whose bootstrap threw is a real state). Every `ask` below carries its own safe
 * answer for that case: a question that was never drawn was never answered, and
 * a caller must not be told somebody agreed to something.
 */
let card: ((question: AppQuestion) => Promise<QuestionAnswer>) | null = null;

/**
 * ASK MAIN, DRAW THE CARD, ANSWER WITH THE CHOSEN WORD — the shape all five of
 * this app's questions share.
 *
 * Main composes (it owns the sentences) and may answer outright (a standing
 * "don't ask again", read before anything is composed, so no card is drawn and
 * nothing flickers). What comes back from the card is the pressed choice's own
 * key, which IS the caller's answer union — no index, no label lookup, and a
 * mismatch between main's composition and the caller's `switch` is a type error
 * rather than a silently wrong answer (see `AppQuestion`).
 *
 * The cast on the way out is the one unchecked step in the chain and it is
 * checked at the other end: main built these choices out of `Answer`'s own
 * members, and the card returns a key it was given.
 */
async function ask<Answer extends string>(
  channel: string,
  payload: unknown,
  /** What the answer is when there is nothing on screen to answer it. */
  unasked: Answer,
  /** Where a ticked "do this every time" goes, for the questions that offer it. */
  remember?: (answer: Answer) => Promise<unknown>,
): Promise<Answer> {
  const asked: Asked<Answer> = await ipcRenderer.invoke(channel, payload);
  if (asked.kind === 'answered') return asked.answer;
  if (card === null) return unasked;
  /*
   * A CARD THAT THREW IS A QUESTION NOBODY ANSWERED, and it resolves like one.
   * The alternative is a rejection travelling back into `questionBefore` or the
   * OCR dialog's Add — call sites written against a promise that always settles
   * — where it would come out as a close that did not happen, with nothing on
   * screen saying why.
   */
  const { key, standing } = await card(asked.question).catch(() => ({ key: asked.question.dismissed, standing: false }));
  const answer = key as Answer;
  /*
   * THE BOX IS ONLY STORED FOR AN ANSWER MAIN SAID IT MAY BE STORED FOR.
   * `remembers` is main's rule — "always put the number back" would make deleting
   * a reference number impossible, with no dialog left to explain why every
   * attempt undoes itself — and this is the one place that could break it.
   */
  if (standing && remember && (asked.question.checkbox?.remembers.includes(answer) ?? false)) {
    await remember(answer);
  }
  return answer;
}

const api: FoundryApi = {
  platform: process.platform,

  hosted: () => ipcRenderer.invoke('app:hosted'),

  openDocumentDialog: () => ipcRenderer.invoke('dialog:open-document'),
  openPath: (candidate) => ipcRenderer.invoke('document:open-path', candidate),
  pathForFile: (file) => webUtils.getPathForFile(file),
  documentBytes: (absolutePath) => ipcRenderer.invoke('document:read-bytes', absolutePath),
  documentSaveCopy: (absolutePath, suggestedName) =>
    ipcRenderer.invoke('document:save-copy', absolutePath, suggestedName),
  reveal: (target) => ipcRenderer.invoke('shell:reveal', target),
  saveExport: (target) => ipcRenderer.invoke('export:save-copy', target),
  /*
   * ── The two questions, and the safe answer each of them keeps ──────────────
   *
   * Keep the tab open; leave the reading alone. Both are the outcome that
   * destroys nothing and costs nothing, which is what an unanswered question has
   * to resolve to. There were FIVE while the block editor and the iframe reader
   * stood: the footnote-reference question and the two heading echoes went with
   * them (docs/RENDERER.md §7).
   */
  confirmClose: (warning) =>
    ask<CloseAnswer>('document:confirm-close', warning, 'keep'),
  confirmReRead: async (prompt) =>
    await ask<ReReadAnswer>('reading:confirm-re-read', prompt, 'leave') === 'again',
  /*
   * AND THE THIRD, whose safe answer is `cancel` for the pair's reason exactly: a
   * question nobody drew is a question nobody agreed to, and a yes here spends
   * hours making a book without the changes on the page in front of somebody.
   *
   * IT IS THE ONLY SAFE DEFAULT NOW, WHERE IT USED TO BE THE SAFEST OF THREE. The
   * retired `without` was at least defensible for a person who had pressed the
   * button; the two answers left are apply (which writes a step nobody asked for)
   * and discard (which destroys work), and neither is a thing to do on behalf of
   * somebody who was never shown a card.
   */
  confirmUnapplied: (warning) =>
    ask<UnappliedAnswer>('book:confirm-unapplied', warning, 'cancel'),
  /*
   * REGISTERED, NEVER CALLED FROM HERE. The renderer hands its card in as the app
   * starts and this holds the reference for the calls above; see
   * `FoundryApi.drawQuestions` for why the drawing has to arrive from that side.
   */
  drawQuestions: (draw) => { card = draw; },

  meta: {
    readPdf: (filePath) => ipcRenderer.invoke('meta:read-pdf', filePath),
    writePdf: (filePath, patch) => ipcRenderer.invoke('meta:write-pdf', filePath, patch),
    readEpub: (filePath) => ipcRenderer.invoke('meta:read-epub', filePath),
    writeEpub: (filePath, patch) => ipcRenderer.invoke('meta:write-epub', filePath, patch),
    writeMint: (projectDir, meta) => ipcRenderer.invoke('meta:mint-write', projectDir, meta),
    stampMint: (filePath, meta) => ipcRenderer.invoke('meta:mint-stamp', filePath, meta),
    mintSeed: (projectDir, scan) => ipcRenderer.invoke('meta:mint-seed', projectDir, scan),
  },

  workspace: {
    planReading: (inputPath, asked) =>
      ipcRenderer.invoke('workspace:plan-reading', inputPath, asked),
    // `from` IS THE ROW THE PRESS NAMED, and `undefined` crosses as `undefined` —
    // which is what every caller that does not send one has always sent. See
    // `FoundryApi.workspace.planExport`.
    planExport: (inputPath, kind, from, keepScan) =>
      ipcRenderer.invoke('workspace:plan-export', inputPath, kind, from, keepScan),
    planTranslation: (inputPath, targetLanguage, from) =>
      ipcRenderer.invoke('workspace:plan-translation', inputPath, targetLanguage, from),
    planSimplification: (inputPath, mode, from) =>
      ipcRenderer.invoke('workspace:plan-simplify', inputPath, mode, from),
    planCleanup: (inputPath, from) => ipcRenderer.invoke('workspace:plan-clean', inputPath, from),
    planAnalysis: (inputPath, categories) =>
      ipcRenderer.invoke('workspace:plan-analysis', inputPath, categories),
    readAnalysis: (projectDir, stepId) =>
      ipcRenderer.invoke('workspace:read-analysis', projectDir, stepId),
  },

  ledger: {
    read: (projectDir) => ipcRenderer.invoke('ledger:read', projectDir),
    go: (projectDir, stepId) => ipcRenderer.invoke('ledger:go', projectDir, stepId),
    standFor: (projectDir, filePath) =>
      ipcRenderer.invoke('ledger:stand-for', projectDir, filePath),
    documentAt: (projectDir) => ipcRenderer.invoke('ledger:document-at', projectDir),
    documentAtStep: (projectDir, stepId) =>
      ipcRenderer.invoke('ledger:document-at-step', projectDir, stepId),
    describeDelete: (projectDir, stepId) =>
      ipcRenderer.invoke('ledger:describe-delete', projectDir, stepId),
    delete: (projectDir, stepId) => ipcRenderer.invoke('ledger:delete', projectDir, stepId),
  },

  book: {
    load: (projectDir) => ipcRenderer.invoke('book:load', projectDir),
    loadAt: (projectDir, stepId) => ipcRenderer.invoke('book:load-at', projectDir, stepId),
    apply: (projectDir, ops) => ipcRenderer.invoke('book:apply', projectDir, ops),
    amend: (projectDir, ops) => ipcRenderer.invoke('book:amend', projectDir, ops),
    view: (target) => ipcRenderer.invoke('book:view', target),
    correct: (projectDir, id, text) => ipcRenderer.invoke('book:correct', projectDir, id, text),
    passDoubt: (projectDir, doubt) => ipcRenderer.invoke('book:pass-doubt', projectDir, doubt),
    pendingSave: (projectDir, stack) =>
      ipcRenderer.invoke('book:pending-save', projectDir, stack),
    pendingRead: (projectDir) => ipcRenderer.invoke('book:pending-read', projectDir),
    pendingClear: (projectDir) => ipcRenderer.invoke('book:pending-clear', projectDir),
  },

  library: {
    dir: () => ipcRenderer.invoke('library:dir'),
    choose: (current) => ipcRenderer.invoke('library:choose', current),
    set: (dir) => ipcRenderer.invoke('library:set', dir),
  },

  ask: {
    start: (request) => ipcRenderer.invoke('ask:start', request),
    cancel: (runId) => ipcRenderer.invoke('ask:cancel', runId),
    sessions: (projectDir) => ipcRenderer.invoke('ask:sessions', projectDir),
    saveSession: (projectDir, session) => ipcRenderer.invoke('ask:save-session', projectDir, session),
    conversations: (projectDir) => ipcRenderer.invoke('ask:conversations', projectDir),
    deleteConversation: (projectDir, id) => ipcRenderer.invoke('ask:delete-conversation', projectDir, id),
    renameConversation: (projectDir, id, title) => ipcRenderer.invoke('ask:rename-conversation', projectDir, id, title),
    onProgress: (listener) => subscribe<AskProgress>('ask:progress', listener),
    presets: () => ipcRenderer.invoke('ask:presets'),
    savePresets: (kept) => ipcRenderer.invoke('ask:save-presets', kept),
  },

  analysis: {
    readCategories: () => ipcRenderer.invoke('analysis:read-categories'),
    writeCategories: (categories) => ipcRenderer.invoke('analysis:write-categories', categories),
    suggestStart: (request) => ipcRenderer.invoke('analysis:suggest-start', request),
    suggestCancel: (runId) => ipcRenderer.invoke('analysis:suggest-cancel', runId),
    onSuggestProgress: (listener) => subscribe<SuggestProgress>('analysis:suggest-progress', listener),
  },

  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    onChanged: (listener) => subscribe<null>('projects:changed', listener),
    describe: (dir) => ipcRenderer.invoke('projects:describe', dir),
    delete: (dir) => ipcRenderer.invoke('projects:delete', dir),
  },

  documents: {
    describe: (filePath) => ipcRenderer.invoke('documents:describe', filePath),
    delete: (filePath) => ipcRenderer.invoke('documents:delete', filePath),
  },

  recents: {
    list: () => ipcRenderer.invoke('recents:list'),
    forget: (filePath) => ipcRenderer.invoke('recents:forget', filePath),
    clear: () => ipcRenderer.invoke('recents:clear'),
  },

  queue: {
    list: () => ipcRenderer.invoke('queue:list'),
    enqueue: (request) => ipcRenderer.invoke('queue:enqueue', request),
    enqueueTranslate: (request) => ipcRenderer.invoke('queue:enqueue-translate', request),
    enqueueCleanTriaged: (request) => ipcRenderer.invoke('queue:enqueue-clean-triaged', request),
    enqueueAnalysis: (request) => ipcRenderer.invoke('queue:enqueue-analysis', request),
    run: (request) => ipcRenderer.invoke('queue:run', request),
    start: () => ipcRenderer.invoke('queue:start'),
    release: (id) => ipcRenderer.invoke('queue:release', id),
    remove: (id) => ipcRenderer.invoke('queue:remove', id),
    cancel: (id) => ipcRenderer.invoke('queue:cancel', id),
    clearFinished: () => ipcRenderer.invoke('queue:clear-finished'),
    setWaitFor: (id, waitFor) => ipcRenderer.invoke('queue:set-wait-for', id, waitFor),
    onChanged: (listener) => subscribe<Job[]>('queue:changed', listener),
  },

  slots: {
    list: () => ipcRenderer.invoke('slots:list'),
    rowsWaitingFor: (name) => ipcRenderer.invoke('slots:rows-waiting-for', name),
  },

  crucible: {
    settings: () => ipcRenderer.invoke('crucible:settings'),
    save: (servers) => ipcRenderer.invoke('crucible:save', servers),
    test: (name) => ipcRenderer.invoke('crucible:test', name),
    testAt: (url, token) => ipcRenderer.invoke('crucible:test-at', url, token),
    add: (name, url, token) => ipcRenderer.invoke('crucible:add', name, url, token),
    addLocal: (name) => ipcRenderer.invoke('crucible:add-local', name),
    addFromPairingFile: () => ipcRenderer.invoke('crucible:add-from-pairing-file'),
    parseConnectCode: (line) => ipcRenderer.invoke('crucible:parse-connect-code', line),
    testConnectCode: (line) => ipcRenderer.invoke('crucible:test-connect-code', line),
    addConnectCode: (line, name) => ipcRenderer.invoke('crucible:add-connect-code', line, name),
    beginRemotePairing: (address) => ipcRenderer.invoke('foundry:crucible-pair-start', address),
    pollRemotePairing: (id) => ipcRenderer.invoke('foundry:crucible-pair-poll', id),
    cancelRemotePairing: () => ipcRenderer.invoke('foundry:crucible-pair-cancel'),
    incomingPairingRequests: (server) => ipcRenderer.invoke('foundry:crucible-pair-requests', server),
    decidePairing: (server, id, code, allow) => ipcRenderer.invoke('foundry:crucible-pair-decide', server, id, code, allow),
    setWslDistro: (distro) => ipcRenderer.invoke('crucible:set-wsl-distro', distro),
    open: (name) => ipcRenderer.invoke('crucible:open', name),
    setNewJobsWaitFor: (choice) => ipcRenderer.invoke('crucible:set-new-jobs-wait-for', choice),
    setQueueGpuDial: (dial) => ipcRenderer.invoke('crucible:set-queue-gpu-dial', dial),
    /*
     * The offer, through the same `ask` every other question in this app uses:
     * main composes or answers outright, and 'later' is what a window with no
     * card to draw on answers — the safe half, because a question nobody saw
     * was not agreed to.
     */
    offerStart: () => ask<'start' | 'later'>('crucible:offer-start', null, 'later'),
    startCrucible: () => ipcRenderer.invoke('crucible:start'),
    catalog: (server) => ipcRenderer.invoke('crucible:catalog', server),
    jobModels: (kind, server) => ipcRenderer.invoke('crucible:job-models', kind, server),
    rememberJobModel: (kind, value, server) => ipcRenderer.invoke('crucible:remember-job-model', kind, value, server),
    pull: (server, kind, id) => ipcRenderer.invoke('crucible:pull', server, kind, id),
    // NOT named `ask`: that is the helper on the line below, and a parameter of
    // that name shadows it into something with no call signature.
    confirmRemoveModel: (about) =>
      ask<'remove' | 'keep'>('crucible:confirm-remove-model', about, 'keep'),
    removeModel: (server, kind, id) =>
      ipcRenderer.invoke('crucible:remove-model', server, kind, id),
    onPullProgress: (listener) =>
      subscribe<CruciblePullProgress>('crucible:pull-progress', listener),
    installPlan: () => ipcRenderer.invoke('crucible:install-plan'),
    install: () => ipcRenderer.invoke('crucible:install'),
    localPresence: () => ipcRenderer.invoke('crucible:local-presence'),
    repair: (server, verifyOnly) => ipcRenderer.invoke('crucible:repair', server, verifyOnly),
    repairStates: () => ipcRenderer.invoke('crucible:repair-states'),
    repairStop: (server) => ipcRenderer.invoke('crucible:repair-stop', server),
    onRepairState: (listener) => subscribe<RepairState>('crucible:repair-state', listener),
    installStatus: () => ipcRenderer.invoke('crucible:install-status'),
    onInstallEvent: (listener) => subscribe<CrucibleInstallEvent>('crucible:install-event', listener),
    installRetry: () => ipcRenderer.invoke('crucible:install-retry'),
    restartWindows: () => ipcRenderer.invoke('crucible:restart-windows'),
    /*
     * The uninstall door's three. The FIRST one is what decides whether the
     * other two are ever drawn — crucible docs/INSTALL-UNINSTALL.md §6.1: the
     * door is for a server this app can prove is this machine's, and never for
     * a registry entry as such. Main refuses on the same answer.
     */
    uninstallAvailability: () => ipcRenderer.invoke('crucible:uninstall-availability'),
    uninstallDryRun: (flags) => ipcRenderer.invoke('crucible:uninstall-dry-run', flags),
    uninstall: (flags) => ipcRenderer.invoke('crucible:uninstall', flags),
    coordination: () => ipcRenderer.invoke('crucible:coordination'),
    coordinate: (name) => ipcRenderer.invoke('crucible:coordinate', name),
    onCoordination: (listener) =>
      subscribe<CrucibleCoordinationState>('crucible:coordination-changed', listener),
    /*
     * The engine's own settings — a window onto ONE server's store, never a
     * copy (crucible docs/PHASE15-HOST.md §5.2). By name, so the address and
     * the token stay in main; the key goes one way, and `SettingsDocument`
     * carries a four-character hint where the engine carries a key.
     */
    engineSettings: (serverName) => ipcRenderer.invoke('crucible:engine-settings', serverName),
    engineSettingsPut: (serverName, patch) =>
      ipcRenderer.invoke('crucible:engine-settings-put', serverName, patch),
    engineUpstreamTest: (serverName, upstream, probe) =>
      ipcRenderer.invoke('crucible:engine-upstream-test', serverName, upstream, probe),
    engineCapability: (serverName) =>
      ipcRenderer.invoke('crucible:engine-capability', serverName),
    serves: (cls) => ipcRenderer.invoke('crucible:serves', cls),
  },

  cloud: {
    settings: () => ipcRenderer.invoke('cloud:settings'),
    save: (providers) => ipcRenderer.invoke('cloud:save', providers),
    test: (provider) => ipcRenderer.invoke('cloud:test', provider),
  },

  /*
   * The host-operations socket. Nothing here knows what a narration is: it
   * carries ids one way and rows the other, and both ends of the family are
   * `host-ops:` — a family this app invented for the socket precisely because
   * the host owns nothing in it (electron/ipc.ts says why in full).
   */
  hostOps: {
    offers: () => ipcRenderer.invoke('host-ops:offers'),
    nodeAction: (projectDir, nodeId, action) =>
      ipcRenderer.invoke('host-ops:node-action', projectDir, nodeId, action),
    nodes: (projectDir) => ipcRenderer.invoke('host-ops:nodes', projectDir),
    state: (projectDir, nodeId) => ipcRenderer.invoke('host-ops:state', projectDir, nodeId),
    passOffer: (inputPath, from) => ipcRenderer.invoke('host-ops:pass-offer', inputPath, from),
    invoke: (operationId, projectDir, nodeId, settings) =>
      ipcRenderer.invoke('host-ops:invoke', operationId, projectDir, nodeId, settings),
    onChanged: (listener) => subscribe<HostNodes>('host-ops:changed', listener),
    /*
     * THE ACTS THEMSELVES, REVISED. The same shape `offers` answers, pushed
     * whole whenever the host's own form changes (`HostOffers`,
     * shared/host-ops.ts) — one more subscription in the same three-shape family
     * the rows and the chip already use.
     */
    onOffersChanged: (listener) => subscribe<HostOffers>('host-ops:offers-changed', listener),
    /*
     * The chip in the chrome. Three doors in the same three shapes as the rows
     * above — a read for the first paint, a push for every change, an invoke for
     * the click — carrying words this app never composes and never reads for
     * meaning (`HostStatus`, shared/host-ops.ts).
     */
    status: () => ipcRenderer.invoke('host-ops:status'),
    onStatusChanged: (listener) =>
      subscribe<HostStatus | null>('host-ops:status-changed', listener),
    openStatus: () => ipcRenderer.invoke('host-ops:status-open'),
  },

  engineInfo: () => ipcRenderer.invoke('engine:info'),
  doctor: (endpointUrl) => ipcRenderer.invoke('doctor:run', endpointUrl),
  settings: {
    read: () => ipcRenderer.invoke('settings:read'),
    write: (patch) => ipcRenderer.invoke('settings:write', patch),
  },

  setup: {
    state: () => ipcRenderer.invoke('setup:state'),
    finish: (skipped, prepare) => ipcRenderer.invoke('setup:finish', skipped, prepare),
    probe: (force) => ipcRenderer.invoke('system:probe', force === true),
  },


  acts: {
    gates: () => ipcRenderer.invoke('acts:gates'),
    // NO PAYLOAD, deliberately: the push says the machine moved, and the gates
    // are read back through the door above rather than pushed, so one shape is
    // assembled in one place and a listener cannot fall behind a reader.
    onChanged: (listener) => subscribe<void>('acts:gates-changed', () => listener()),
  },


  capture: {
    create: (title) => ipcRenderer.invoke('capture:create', title),
    intake: (projectDir, paths) => ipcRenderer.invoke('capture:intake', projectDir, paths),
    onIntakeProgress: (listener) => subscribe<CaptureIntakeProgress>('capture:intake-progress', listener),
    recipeLoad: (projectDir) => ipcRenderer.invoke('capture:recipe-load', projectDir),
    remove: (projectDir, photoIds) => ipcRenderer.invoke('capture:remove', projectDir, photoIds),
    recipeSave: (projectDir, recipe) => ipcRenderer.invoke('capture:recipe-save', projectDir, recipe),
    mintBegin: (projectDir) => ipcRenderer.invoke('capture:mint-begin', projectDir),
    mintPage: (mintId, index, jpeg) => ipcRenderer.invoke('capture:mint-page', mintId, index, jpeg),
    mintCommit: (mintId) => ipcRenderer.invoke('capture:mint-commit', mintId),
    mintAbort: (mintId) => ipcRenderer.invoke('capture:mint-abort', mintId),
    pdfStageBegin: () => ipcRenderer.invoke('capture:pdf-stage-begin'),
    pdfStagePage: (stageId, name, png) => ipcRenderer.invoke('capture:pdf-stage-page', stageId, name, png),
    pdfStageRelease: (stageId) => ipcRenderer.invoke('capture:pdf-stage-release', stageId),
  },
  onDocumentOpened: (listener) => subscribe<string>('document:opened', listener),
  onDocumentRelocated: (listener) =>
    subscribe<{ from: string; to: string }>('document:relocated', listener),
  onDocumentNotice: (listener) => subscribe<string>('document:notice', listener),
  onNavigate: (listener) => subscribe<string>('app:navigate', listener),
  onProjectOpen: (listener) =>
    subscribe<{ dir: string; originalPath: string | null; managed: boolean }>('project:open', listener),
  onMenuAction: (listener) => subscribe<MenuAction>('menu:action', listener),
  // The window is going and the documents in it have not been asked yet. The
  // payload is nothing — what is open is the renderer's own business, and this
  // says only that the question is now due.
  onWindowClosing: (listener) => subscribe<void>('window:closing', () => listener()),
  letWindowClose: (go) => ipcRenderer.invoke('window:let-go', go),
  closeWindow: () => ipcRenderer.invoke('window:close'),
};

contextBridge.exposeInMainWorld('foundry', api);

/*
 * BOOKFORGE'S OWN PUSHES INTO ITS BOOK WINDOW, under a key of their own so the
 * library's `FoundryApi` stays exactly the library's. Read by
 * src/app/core/bookforge-window.ts.
 *
 * `host-ops:notice`: one line for the window's notice tray, said by BookForge
 * about work it did for this window (the Narrate overlay: "it is queued").
 */
contextBridge.exposeInMainWorld('bookforgeWindow', {
  onHostNotice: (listener: (text: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, text: string): void => listener(text);
    ipcRenderer.on('host-ops:notice', handler);
    return () => { ipcRenderer.removeListener('host-ops:notice', handler); };
  },
});
