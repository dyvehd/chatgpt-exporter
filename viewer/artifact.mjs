const identifier = /^[A-Z][A-Za-z0-9_$]*$/;

/**
 * Returns the compiled DIL payload stored on an assistant message, if present.
 * Only known, serializable fields are exposed to the preview UI.
 */
export function artifactOf(node) {
  if (node.message?.author?.role !== 'assistant') return null;
  const meta = node.message.metadata?.model_dil_v2;
  if (!meta || typeof meta.code !== 'string' || !meta.code.trim()) return null;
  const results = meta.appData?.opGenui?.componentResults;
  const names = new Set();
  for (const name of Array.isArray(meta.requiredComponents) ? meta.requiredComponents : []) {
    if (typeof name === 'string' && identifier.test(name)) names.add(name);
  }
  if (results && typeof results === 'object') {
    for (const result of Object.values(results)) {
      if (typeof result?.componentName === 'string' && identifier.test(result.componentName)) names.add(result.componentName);
    }
  }
  const viewState = node.message.metadata?.view_state;
  const state = viewState && typeof viewState === 'object' ?
    (viewState.root && typeof viewState.root === 'object' && !Array.isArray(viewState.root) ? viewState.root : viewState) : {};
  return {
    code: meta.code,
    constants: meta.constants && typeof meta.constants === 'object' ? meta.constants : {},
    appData: meta.appData && typeof meta.appData === 'object' ? meta.appData : {},
    hosts: [...names],
    initialState: Array.isArray(state) ? {} : state,
    fallbackMarkdown: typeof meta.fallbackMarkdown === 'string' ? meta.fallbackMarkdown : ''
  };
}

/** True when any projected message in this chat carries a previewable artifact. */
export function hasArtifact(data) {
  for (const chat of Object.values(data.chats)) {
    for (const node of Object.values(chat.nodes)) if (artifactOf(node)) return true;
  }
  return false;
}
