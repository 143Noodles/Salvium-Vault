'use strict';

// Atomic tail replacement for the spent key-image index and its precomputed
// binary wire buffer (36 bytes/record: key_image[32] + height u32 LE, sorted
// ascending by height).
//
// Replacing the tail after reading/extracting the refreshed .bin makes rollback +
// insert a single synchronous turn, copies the unchanged historical prefix in
// native memcpy into a fresh Buffer (leaving the prior Buffer untouched for any
// in-flight HTTP response), and only encodes the newly extracted tail records.

const SPENT_INDEX_BIN_RECORD_SIZE = 36;

function encodeSpentIndexRecord(buf, offset, item) {
    if (typeof item.ki === 'string' && item.ki.length === 64) {
        Buffer.from(item.ki, 'hex').copy(buf, offset, 0, 32);
    } else {
        buf.fill(0, offset, offset + 32);
    }
    buf.writeUInt32LE((item.h || 0) >>> 0, offset + 32);
}

function rebuildSpentIndexBinFrom(source) {
    const list = source || [];
    const buf = Buffer.alloc(list.length * SPENT_INDEX_BIN_RECORD_SIZE);
    let off = 0;
    for (const item of list) {
        encodeSpentIndexRecord(buf, off, item);
        off += SPENT_INDEX_BIN_RECORD_SIZE;
    }
    return { buf, len: off };
}

function appendSpentIndexBinInto(bin, items) {
    if (!items || items.length === 0) return bin;
    const extra = items.length * SPENT_INDEX_BIN_RECORD_SIZE;
    const needed = bin.len + extra;
    let target = bin;
    if (needed > bin.buf.length) {
        const cap = Math.max(needed, bin.buf.length * 2, 1 << 20);
        const grown = Buffer.alloc(cap);
        if (bin.len > 0) {
            bin.buf.copy(grown, 0, 0, bin.len);
        }
        target = { buf: grown, len: bin.len };
    }
    let off = target.len;
    for (const item of items) {
        encodeSpentIndexRecord(target.buf, off, item);
        off += SPENT_INDEX_BIN_RECORD_SIZE;
    }
    target.len = off;
    return target;
}

function findFirstIndexAtOrAboveHeight(sortedEntries, cutoff) {
    let low = 0;
    let high = sortedEntries.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if ((sortedEntries[mid].h || 0) < cutoff) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low;
}

function findFirstBinIndexAtOrAboveHeight(bin, cutoff) {
    const total = Math.floor((bin && bin.len ? bin.len : 0) / SPENT_INDEX_BIN_RECORD_SIZE);
    let low = 0;
    let high = total;
    while (low < high) {
        const mid = (low + high) >>> 1;
        const h = bin.buf.readUInt32LE(mid * SPENT_INDEX_BIN_RECORD_SIZE + 32);
        if (h < cutoff) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low;
}

function replaceSpentIndexTail({
    spends,
    byHeight,
    bin,
    cutoff = null,
    incomingEntries = [],
    newLastScannedHeight = null,
    currentLastScannedHeight = 0,
}) {
    const hasCutoff = cutoff !== null && cutoff !== undefined && Number.isFinite(Number(cutoff));
    const normalizedCutoff = hasCutoff ? Math.max(0, Math.floor(Number(cutoff))) : null;

    let workingByHeight = byHeight || [];
    let removedCount = 0;
    let forceFullRebuildBin = false;
    let nextLastScannedHeight = Number(currentLastScannedHeight || 0);

    if (hasCutoff) {
        const fastCandidate = workingByHeight.length === spends.size;
        if (fastCandidate) {
            const keepCount = findFirstIndexAtOrAboveHeight(workingByHeight, normalizedCutoff);
            const tailCount = workingByHeight.length - keepCount;
            if (tailCount > 0) {
                for (let i = keepCount; i < workingByHeight.length; i++) {
                    if (spends.delete(workingByHeight[i].ki)) {
                        removedCount++;
                    }
                }
                workingByHeight.length = keepCount;
            }
            const stillHasStaleTail =
                spends.size !== workingByHeight.length ||
                (keepCount > 0 && (workingByHeight[keepCount - 1].h || 0) >= normalizedCutoff);
            if (stillHasStaleTail) {
                forceFullRebuildBin = true;
            }
        } else {
            forceFullRebuildBin = true;
        }

        if (forceFullRebuildBin) {
            for (const [ki, v] of spends.entries()) {
                if ((v.h || 0) >= normalizedCutoff) {
                    spends.delete(ki);
                    removedCount++;
                }
            }
            workingByHeight = workingByHeight.filter((e) => (e.h || 0) < normalizedCutoff);
        }

        if (nextLastScannedHeight >= normalizedCutoff) {
            nextLastScannedHeight = Math.max(0, normalizedCutoff - 1);
        }
    }

    const keptByHeightCount = workingByHeight.length;
    const prevMaxHeight = keptByHeightCount > 0 ? (workingByHeight[keptByHeightCount - 1].h || 0) : -1;

    const addedEntries = [];
    for (const entry of (incomingEntries || [])) {
        if (!entry || !entry.key_image || spends.has(entry.key_image)) continue;
        const height = Number(entry.height || 0);
        spends.set(entry.key_image, {
            tx: entry.tx_hash,
            h: height,
            idx: entry.tx_index,
        });
        addedEntries.push({
            ki: entry.key_image,
            tx: entry.tx_hash,
            h: height,
            idx: entry.tx_index,
        });
    }

    if (addedEntries.length > 1) {
        addedEntries.sort((a, b) => (a.h || 0) - (b.h || 0));
    }

    const incomingOrderedAfterKept =
        addedEntries.length === 0 || (addedEntries[0].h || 0) >= prevMaxHeight;

    let nextBin = bin;
    let usedFastPath = true;

    if (hasCutoff) {
        if (removedCount === 0 && addedEntries.length === 0 && !forceFullRebuildBin) {
            nextBin = bin;
        } else {
            const keepBinCount = findFirstBinIndexAtOrAboveHeight(bin, normalizedCutoff);
            const canFastCopy =
                !forceFullRebuildBin &&
                keepBinCount === keptByHeightCount &&
                incomingOrderedAfterKept;

            if (canFastCopy) {
                for (const item of addedEntries) {
                    workingByHeight.push(item);
                }
                const keptBytes = keepBinCount * SPENT_INDEX_BIN_RECORD_SIZE;
                const addedBytes = addedEntries.length * SPENT_INDEX_BIN_RECORD_SIZE;
                const totalBytes = keptBytes + addedBytes;
                const headroom = Math.min(4 * 1024 * 1024, Math.max(65536, addedBytes * 2));
                const nextBuf = Buffer.allocUnsafe(totalBytes + headroom);
                if (keptBytes > 0) {
                    bin.buf.copy(nextBuf, 0, 0, keptBytes);
                }
                let off = keptBytes;
                for (const item of addedEntries) {
                    encodeSpentIndexRecord(nextBuf, off, item);
                    off += SPENT_INDEX_BIN_RECORD_SIZE;
                }
                nextBin = { buf: nextBuf, len: totalBytes };
            } else {
                usedFastPath = false;
                for (const item of addedEntries) {
                    workingByHeight.push(item);
                }
                workingByHeight.sort((a, b) => (a.h || 0) - (b.h || 0));
                nextBin = rebuildSpentIndexBinFrom(workingByHeight);
            }
        }
    } else if (addedEntries.length > 0) {
        const prevBinCount = Math.floor((bin && bin.len ? bin.len : 0) / SPENT_INDEX_BIN_RECORD_SIZE);
        const prevBinMaxHeight = prevBinCount > 0
            ? bin.buf.readUInt32LE((prevBinCount - 1) * SPENT_INDEX_BIN_RECORD_SIZE + 32)
            : -1;
        const canFastAppend =
            prevBinCount === keptByHeightCount &&
            incomingOrderedAfterKept &&
            (addedEntries[0].h || 0) >= prevBinMaxHeight;

        if (canFastAppend) {
            for (const item of addedEntries) {
                workingByHeight.push(item);
            }
            nextBin = appendSpentIndexBinInto(bin, addedEntries);
        } else {
            usedFastPath = false;
            for (const item of addedEntries) {
                workingByHeight.push(item);
            }
            workingByHeight.sort((a, b) => (a.h || 0) - (b.h || 0));
            nextBin = rebuildSpentIndexBinFrom(workingByHeight);
        }
    }

    if (newLastScannedHeight !== null && newLastScannedHeight !== undefined && Number.isFinite(Number(newLastScannedHeight))) {
        const candidateHeight = Math.floor(Number(newLastScannedHeight));
        if (candidateHeight > nextLastScannedHeight) {
            nextLastScannedHeight = candidateHeight;
        }
    }

    return {
        byHeight: workingByHeight,
        bin: nextBin,
        lastScannedHeight: nextLastScannedHeight,
        removedCount,
        addedCount: addedEntries.length,
        usedFastPath,
    };
}

module.exports = {
    SPENT_INDEX_BIN_RECORD_SIZE,
    encodeSpentIndexRecord,
    rebuildSpentIndexBinFrom,
    appendSpentIndexBinInto,
    findFirstIndexAtOrAboveHeight,
    findFirstBinIndexAtOrAboveHeight,
    replaceSpentIndexTail,
};
