/**
 * fix-webm-duration.js
 * Patches the EBML Duration field in a WebM Blob produced by MediaRecorder.
 * Self-contained — no external dependencies.
 * Bundled locally to satisfy MV3 Content Security Policy (no remote scripts).
 *
 * Exported as:  window.fixWebmDuration  (browser global)
 *               module.exports          (CommonJS)
 *
 * Usage:
 *   const fixed = await fixWebmDuration(blob, durationMs);
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.fixWebmDuration = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Raw EBML element IDs (marker bits are part of the constant value)
  const ID = {
    Segment:       0x18538067,
    Info:          0x1549A966,
    Duration:      0x4489,
    TimecodeScale: 0x2AD7B1,
    Void:          0xEC,
  };

  // Read an EBML element ID (variable-width; marker bits kept as part of the ID)
  function readId(view, pos) {
    const b = view.getUint8(pos);
    const w = b >= 0x80 ? 1 : b >= 0x40 ? 2 : b >= 0x20 ? 3 : 4;
    let id = b;
    for (let i = 1; i < w; i++) id = (id << 8) | view.getUint8(pos + i);
    return { id: id >>> 0, width: w };
  }

  // Read an EBML vint size (marker bit stripped; returns Infinity for unknown size)
  function readSize(view, pos) {
    const b = view.getUint8(pos);
    let w, mask;
    if      (b & 0x80) { w = 1; mask = 0x7F; }
    else if (b & 0x40) { w = 2; mask = 0x3F; }
    else if (b & 0x20) { w = 3; mask = 0x1F; }
    else if (b & 0x10) { w = 4; mask = 0x0F; }
    else if (b & 0x08) { w = 5; mask = 0x07; }
    else if (b & 0x04) { w = 6; mask = 0x03; }
    else if (b & 0x02) { w = 7; mask = 0x01; }
    else               { w = 8; mask = 0x00; }
    let val = b & mask;
    let isMax = (val === mask);
    for (let i = 1; i < w; i++) {
      const bi = view.getUint8(pos + i);
      val = val * 256 + bi;
      if (bi !== 0xFF) isMax = false;
    }
    return { size: isMax ? Infinity : val, width: w };
  }

  // Encode a numeric size as the shortest possible EBML vint
  function encodeSize(val) {
    if (val < 0x7F)     return new Uint8Array([0x80 | val]);
    if (val < 0x3FFF)   return new Uint8Array([0x40 | (val >> 8), val & 0xFF]);
    if (val < 0x1FFFFF) return new Uint8Array([0x20 | (val >> 16), (val >> 8) & 0xFF, val & 0xFF]);
    return new Uint8Array([
      0x10 | ((val >>> 24) & 0x0F),
      (val >> 16) & 0xFF,
      (val >> 8)  & 0xFF,
       val        & 0xFF,
    ]);
  }

  // Encode an element ID constant back to its byte representation
  function encodeId(id) {
    if (id <= 0xFF)     return new Uint8Array([id]);
    if (id <= 0xFFFF)   return new Uint8Array([id >> 8, id & 0xFF]);
    if (id <= 0xFFFFFF) return new Uint8Array([(id >> 16) & 0xFF, (id >> 8) & 0xFF, id & 0xFF]);
    return new Uint8Array([(id >>> 24) & 0xFF, (id >> 16) & 0xFF, (id >> 8) & 0xFF, id & 0xFF]);
  }

  // Build the 11-byte Duration element: ID(2) + size vint(1, value=8) + float64(8)
  function makeDurationElem(ticks) {
    const out = new Uint8Array(11);
    out[0] = 0x44; out[1] = 0x89; // ID 0x4489
    out[2] = 0x88;                  // size vint: 0x80|8 = 8 bytes of payload
    new DataView(out.buffer).setFloat64(3, ticks, false); // big-endian IEEE 754
    return out;
  }

  function concat(...bufs) {
    const total = bufs.reduce((s, b) => s + b.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const b of bufs) { out.set(b, off); off += b.length; }
    return out;
  }

  function patch(buffer, durationMs) {
    const view = new DataView(buffer);
    const u8   = new Uint8Array(buffer);
    const end  = buffer.byteLength;

    // ── 1. Skip EBML header; find Segment body start ───────────────────────
    let segBody = -1;
    for (let pos = 0; pos < end - 4;) {
      const { id, width: iw } = readId(view, pos);
      const { size, width: sw } = readSize(view, pos + iw);
      if (id === ID.Segment) { segBody = pos + iw + sw; break; }
      if (size === Infinity) break;
      pos += iw + sw + size;
    }
    if (segBody < 0) return buffer;

    // ── 2. Find Info element inside Segment ───────────────────────────────
    let infoPos = -1, infoBody = -1, infoBodyEnd = -1;
    for (let pos = segBody; pos < end - 4;) {
      const { id, width: iw } = readId(view, pos);
      const { size, width: sw } = readSize(view, pos + iw);
      if (id === ID.Info) {
        infoPos     = pos;
        infoBody    = pos + iw + sw;
        infoBodyEnd = size === Infinity ? end : infoBody + size;
        break;
      }
      if (size === Infinity) break;
      pos += iw + sw + size;
    }
    if (infoPos < 0) return buffer;

    // ── 3. Read TimecodeScale (nanoseconds per tick; default 1 000 000 ns) ──
    let timecodeScale = 1_000_000;
    for (let pos = infoBody; pos < infoBodyEnd - 2;) {
      const { id, width: iw } = readId(view, pos);
      const { size, width: sw } = readSize(view, pos + iw);
      if (id === ID.TimecodeScale) {
        let v = 0;
        for (let i = 0; i < size; i++) v = v * 256 + u8[pos + iw + sw + i];
        timecodeScale = v;
        break;
      }
      if (size === Infinity) break;
      pos += iw + sw + size;
    }

    // Duration in timecode ticks: durationMs * 1e6 / timecodeScaleNs
    const ticks   = (durationMs * 1_000_000) / timecodeScale;
    const durElem = makeDurationElem(ticks); // always 11 bytes

    // ── 4a. Duration element already present — overwrite in-place ─────────
    for (let pos = infoBody; pos < infoBodyEnd - 2;) {
      const { id, width: iw } = readId(view, pos);
      const { size, width: sw } = readSize(view, pos + iw);
      if (id === ID.Duration) {
        const result = new Uint8Array(buffer);
        result.set(durElem, pos);
        return result.buffer;
      }
      if (size === Infinity) break;
      pos += iw + sw + size;
    }

    // ── 4b. Void element large enough — repurpose it ──────────────────────
    for (let pos = infoBody; pos < infoBodyEnd - 1;) {
      const { id, width: iw } = readId(view, pos);
      const { size, width: sw } = readSize(view, pos + iw);
      const total = iw + sw + size;
      if (id === ID.Void && size !== Infinity && total >= durElem.length) {
        const result = new Uint8Array(buffer);
        result.set(durElem, pos);
        // Fill any leftover bytes with a smaller Void element
        const leftover = total - durElem.length;
        if (leftover >= 2) {
          const voidContent = leftover - 2; // 1-byte Void ID + 1-byte size vint
          if (voidContent <= 0x7F) {
            result[pos + durElem.length]     = 0xEC;
            result[pos + durElem.length + 1] = 0x80 | voidContent;
          }
        }
        return result.buffer;
      }
      if (size === Infinity) break;
      pos += iw + sw + size;
    }

    // ── 4c. No slot found — splice Duration at the start of Info body ──────
    // Re-encode the Info element with the updated (larger) size.
    const newInfoBody  = concat(durElem, u8.slice(infoBody, infoBodyEnd));
    const infoIdEnc    = encodeId(ID.Info);
    const infoSizeEnc  = encodeSize(newInfoBody.length);
    return concat(
      u8.slice(0, infoPos),
      infoIdEnc,
      infoSizeEnc,
      newInfoBody,
      u8.slice(infoBodyEnd),
    ).buffer;
  }

  return async function fixWebmDuration(blob, durationMs) {
    if (!durationMs || durationMs <= 0) return blob;
    const buf     = await blob.arrayBuffer();
    const patched = patch(buf, durationMs);
    return new Blob([patched], { type: blob.type || 'video/webm' });
  };
}));
