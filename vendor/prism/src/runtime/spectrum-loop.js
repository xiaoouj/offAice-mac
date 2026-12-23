/* Codex Prism · GPL-3.0-only · Keep the bundled fragmented MP4 on one decode timeline. */
function spectrumStream(video, blob, fallback) {
  const cycleSeconds = 12;
  const type = 'video/mp4; codecs="avc1.64002a"';
  let source, url;
  try {
    if (!win.MediaSource?.isTypeSupported(type)) return null;
    source = new win.MediaSource();
    url = URL.createObjectURL(source);
  } catch {
    return null;
  }
  const events = new AbortController();
  const { signal } = events;
  let buffer, offset = 0, reading = false;

  function dispose() {
    events.abort();
    URL.revokeObjectURL(url);
  }
  function fail() {
    if (!signal.aborted) fallback();
  }

  // Keep a few seconds on either side of playback. Browser media events drive the
  // queue, so neither a frame timer nor a second decoder runs while paused.
  async function pump() {
    if (!buffer || signal.aborted || reading || buffer.updating || source.readyState !== 'open') return;
    try {
      const ranges = buffer.buffered;
      const now = video.currentTime;
      const end = ranges.length ? ranges.end(ranges.length - 1) : 0;
      if (ranges.length && now - ranges.start(0) > 5) {
        buffer.remove(0, now - 3);
        return;
      }
      if (end - now >= 3) return;
      if (offset === blob.size) {
        // Use the exact period rather than adding rounded buffered ranges on every lap.
        if (!end) return fail();
        buffer.timestampOffset += cycleSeconds;
        offset = 0;
      }
      reading = true;
      const part = await blob.slice(offset, offset + 2 * 1024 * 1024).arrayBuffer();
      if (signal.aborted) return;
      offset += part.byteLength;
      buffer.appendBuffer(part);
    } catch {
      fail();
    } finally {
      reading = false;
    }
  }

  source.addEventListener('sourceopen', () => {
    try {
      buffer = source.addSourceBuffer(type);
      source.duration = cycleSeconds;
      buffer.addEventListener('error', fail, { signal });
      buffer.addEventListener('updateend', pump, { signal });
      pump();
    } catch {
      fail();
    }
  }, { signal, once: true });
  video.addEventListener('timeupdate', pump, { signal });
  video.addEventListener('error', fail, { signal });
  return { url, dispose };
}
