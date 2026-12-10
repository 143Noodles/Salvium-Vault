'use strict';

// Walks the records of a CSP v6 chunk (layout written by convert_epee_to_csp_with_index):
//   header: "CSP" version u8 | start u32 | tx count u32
//   record: tx pubkey 32 | height u32 | coinbase u8 | [inputs u16 + 32 each, non-coinbase]
//           | outputs u16 | per output: key 32, type u8, view tag 4, has_additional u8 [+32]
// Every block contributes its coinbase record, so a complete chunk's records run from its
// first block to its last. A chunk cut short (635000-635999 stopped at 635480 when the
// daemon capped a getblocks.bin reply) is visible from the records alone, with or without
// a coverage record or TXI sibling.

function readCspRecordSpan(buf) {
    const span = { txCount: 0, firstHeight: -1, lastHeight: -1, exact: false };
    if (!Buffer.isBuffer(buf) || buf.length < 12 || buf.toString('latin1', 0, 3) !== 'CSP') return span;
    span.txCount = buf.readUInt32LE(8);
    let p = 12;
    let first = Infinity;
    let last = -1;
    try {
        for (let i = 0; i < span.txCount; i++) {
            if (p + 37 > buf.length) return span;
            const height = buf.readUInt32LE(p + 32);
            const coinbase = buf[p + 36];
            p += 37;
            if (!coinbase) {
                const inputs = buf.readUInt16LE(p);
                p += 2 + inputs * 32;
            }
            const outputs = buf.readUInt16LE(p);
            p += 2;
            for (let o = 0; o < outputs; o++) {
                p += 37;
                const hasAdditional = buf[p];
                p += 1 + (hasAdditional ? 32 : 0);
            }
            if (p > buf.length) return span;
            if (height < first) first = height;
            if (height > last) last = height;
        }
    } catch (_) {
        return span;
    }
    span.firstHeight = span.txCount > 0 ? first : -1;
    span.lastHeight = last;
    span.exact = p === buf.length;
    return span;
}

// The genesis chunk is a known empty placeholder; every other chunk must parse exactly and
// cover its whole nominal range.
function isCspChunkComplete(span, chunkStart, chunkEnd) {
    if (chunkStart === 0) return true;
    return !!span && span.exact && span.txCount > 0 &&
        span.firstHeight === chunkStart && span.lastHeight === chunkEnd;
}

module.exports = { readCspRecordSpan, isCspChunkComplete };
