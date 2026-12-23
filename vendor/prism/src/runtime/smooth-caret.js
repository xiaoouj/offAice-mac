/* Codex Prism · GPL-3.0-only · 2026-12-14
 * The overlay only reads ranges and is a sibling of the editable. Chromium
 * retains the real selection, composition text and IME candidate anchor. */
function mountSmoothCaret() {
  let controller;
  const enabled = () => config.smoothCaret && !(config.deepSleep && doc.hidden) && moving() && doc.hasFocus()
    && doc.activeElement?.matches(editorSel) && doc.activeElement.isContentEditable;
  function stop() {
    controller?.teardown();
    controller = null;
  }
  function queue(typing = false, refresh = false) {
    if (!enabled()) return stop();
    if (!controller) controller = caretCore.createSmoothCaretController({
      isDestroyed: () => disposed, isEnabled: enabled, setAttrIfChanged: setAttr, runGuardedMut: fn => fn(),
    });
    // IMEs can replace a syllable with another of the same length and offset.
    // Re-read its geometry on the next frame, once the browser updates the range.
    if (typing) controller.invalidateSelection();
    if (refresh) controller.bumpMetricsEpoch();
    controller.queue(typing, false, refresh, typing);
  }
  listen(doc, 'selectionchange', () => { if (controller || enabled()) queue(); });
  listen(doc, 'focusin', () => queue(false, true));
  listen(doc, 'focusout', stop);
  listen(win, 'blur', stop);
  listen(win, 'focus', () => queue(false, true));
  for (const event of ['input', 'compositionstart', 'compositionupdate', 'compositionend']) {
    listen(doc, event, ev => {
      if (ev.target.closest?.(editorSel)) queue(true, event === 'compositionend');
    }, { capture: true });
  }
  return { apply: () => queue(false, true), destroy: stop };
}
