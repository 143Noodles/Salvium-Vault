'use strict';

// getblocks.bin replies are epee portable-storage objects. The daemon stops a reply once it
// passes ~100 MiB (FIND_BLOCKCHAIN_SUPPLEMENT_MAX_SIZE), so a 1000-block chunk of very large
// blocks arrives in several pages (635000-635999 reached 156 MB; one reply held 483 blocks).
// mergeGetBlocksPages splices consecutive pages into one reply so every consumer (CSP/TXI
// conversion, spent index, stake cache, the raw .bin cache) still sees one complete chunk.

const HEADER_SIZE = 9; // two 4-byte signatures + format version
const TYPE_INT64 = 1, TYPE_INT32 = 2, TYPE_INT16 = 3, TYPE_INT8 = 4;
const TYPE_UINT64 = 5, TYPE_UINT32 = 6, TYPE_UINT16 = 7, TYPE_UINT8 = 8;
const TYPE_DOUBLE = 9, TYPE_STRING = 10, TYPE_BOOL = 11, TYPE_OBJECT = 12, TYPE_ARRAY = 13;
const FLAG_ARRAY = 0x80;
const FIXED_SIZES = {
    [TYPE_INT64]: 8, [TYPE_UINT64]: 8, [TYPE_DOUBLE]: 8,
    [TYPE_INT32]: 4, [TYPE_UINT32]: 4,
    [TYPE_INT16]: 2, [TYPE_UINT16]: 2,
    [TYPE_INT8]: 1, [TYPE_UINT8]: 1, [TYPE_BOOL]: 1,
};
const SPLICED_ARRAYS = ['blocks', 'output_indices'];

function readVarint(buf, pos) {
    if (pos >= buf.length) throw new Error('epee varint out of range');
    const width = 1 << (buf[pos] & 0x03);
    if (pos + width > buf.length) throw new Error('epee varint truncated');
    let value = 0n;
    for (let i = width - 1; i >= 0; i--) value = (value << 8n) | BigInt(buf[pos + i]);
    value >>= 2n;
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('epee varint too large');
    return { value: Number(value), end: pos + width };
}

function writeVarint(value) {
    if (value <= 63) return Buffer.from([value << 2]);
    if (value <= 16383) { const b = Buffer.alloc(2); b.writeUInt16LE((value << 2) | 1, 0); return b; }
    if (value <= 1073741823) { const b = Buffer.alloc(4); b.writeUInt32LE(((value << 2) | 2) >>> 0, 0); return b; }
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE((BigInt(value) << 2n) | 3n, 0);
    return b;
}

function skipValue(buf, pos, type) {
    const fixed = FIXED_SIZES[type];
    if (fixed) {
        if (pos + fixed > buf.length) throw new Error('epee value truncated');
        return pos + fixed;
    }
    if (type === TYPE_STRING) {
        const len = readVarint(buf, pos);
        if (len.end + len.value > buf.length) throw new Error('epee string truncated');
        return len.end + len.value;
    }
    if (type === TYPE_OBJECT) return parseSection(buf, pos).end;
    if (type === TYPE_ARRAY) {
        if (pos >= buf.length) throw new Error('epee nested array truncated');
        return skipArray(buf, pos + 1, buf[pos] & 0x7f).end;
    }
    throw new Error(`unsupported epee type ${type}`);
}

function skipArray(buf, pos, elemType) {
    const count = readVarint(buf, pos);
    const elems = [];
    let p = count.end;
    for (let i = 0; i < count.value; i++) {
        const start = p;
        p = skipValue(buf, p, elemType);
        elems.push({ start, end: p });
    }
    return { elems, end: p };
}

function parseSection(buf, pos) {
    const count = readVarint(buf, pos);
    let p = count.end;
    const entries = [];
    for (let i = 0; i < count.value; i++) {
        const entryStart = p;
        if (p >= buf.length) throw new Error('epee entry truncated');
        const nameLen = buf[p];
        const name = buf.toString('latin1', p + 1, p + 1 + nameLen);
        p += 1 + nameLen;
        if (p >= buf.length) throw new Error('epee entry type truncated');
        const typeByte = buf[p++];
        const entry = { name, entryStart, typeByte, valueStart: p };
        if (typeByte & FLAG_ARRAY) {
            const arr = skipArray(buf, p, typeByte & 0x7f);
            entry.elems = arr.elems;
            p = arr.end;
        } else {
            p = skipValue(buf, p, typeByte);
        }
        entry.end = p;
        entries.push(entry);
    }
    return { entries, end: p };
}

function readUintEntry(buf, entry) {
    if (!entry || (entry.typeByte & FLAG_ARRAY)) return null;
    const p = entry.valueStart;
    switch (entry.typeByte) {
        case TYPE_UINT64: case TYPE_INT64: return Number(buf.readBigUInt64LE(p));
        case TYPE_UINT32: case TYPE_INT32: return buf.readUInt32LE(p);
        case TYPE_UINT16: case TYPE_INT16: return buf.readUInt16LE(p);
        case TYPE_UINT8: case TYPE_INT8: return buf[p];
        default: return null;
    }
}

// Block count, start height and chain height of one getblocks.bin reply.
function readGetBlocksPage(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < HEADER_SIZE + 1) throw new Error('getblocks reply too short');
    const root = parseSection(buf, HEADER_SIZE);
    const byName = new Map(root.entries.map((e) => [e.name, e]));
    const blocks = byName.get('blocks');
    return {
        root,
        byName,
        blockCount: blocks && blocks.elems ? blocks.elems.length : 0,
        startHeight: readUintEntry(buf, byName.get('start_height')),
        currentHeight: readUintEntry(buf, byName.get('current_height')),
    };
}

// pages[i] must start where pages[i-1] ended. Blocks past endHeight (inclusive) are dropped,
// as are their output_indices; every other field comes from the first page.
function mergeGetBlocksPages(pages, firstStart, endHeight) {
    if (!Array.isArray(pages) || pages.length === 0) throw new Error('no getblocks pages');
    const parsed = pages.map(readGetBlocksPage);
    const keep = { blocks: [], output_indices: [] };
    let expectedStart = firstStart;
    let withIndices = 0;
    parsed.forEach((page, i) => {
        if (page.startHeight !== null && page.startHeight !== expectedStart) {
            throw new Error(`getblocks page ${i} starts at ${page.startHeight}, expected ${expectedStart}`);
        }
        const take = Math.max(0, Math.min(page.blockCount, endHeight - expectedStart + 1));
        const blocks = page.byName.get('blocks');
        const indices = page.byName.get('output_indices');
        const indexCount = indices && indices.elems ? indices.elems.length : 0;
        if (indexCount > 0) {
            if (indexCount !== page.blockCount) {
                throw new Error(`getblocks page ${i} has ${indexCount} output_indices for ${page.blockCount} blocks`);
            }
            withIndices++;
        }
        for (let b = 0; b < take; b++) {
            keep.blocks.push(pages[i].subarray(blocks.elems[b].start, blocks.elems[b].end));
            if (indexCount > 0) keep.output_indices.push(pages[i].subarray(indices.elems[b].start, indices.elems[b].end));
        }
        expectedStart += page.blockCount;
    });
    if (withIndices !== 0 && withIndices !== parsed.length) {
        throw new Error('getblocks pages disagree on output_indices');
    }

    const first = pages[0];
    const out = [first.subarray(0, HEADER_SIZE), writeVarint(parsed[0].root.entries.length)];
    for (const entry of parsed[0].root.entries) {
        if (SPLICED_ARRAYS.includes(entry.name) && (entry.typeByte & FLAG_ARRAY)) {
            out.push(first.subarray(entry.entryStart, entry.valueStart));
            out.push(writeVarint(keep[entry.name].length));
            out.push(...keep[entry.name]);
        } else {
            out.push(first.subarray(entry.entryStart, entry.end));
        }
    }
    return { buffer: Buffer.concat(out), blockCount: keep.blocks.length };
}

module.exports = { readGetBlocksPage, mergeGetBlocksPages };
