// The native reply is a length-prefixed UTF-8 header followed by one or two
// contiguous RGBA8 planes. Share the first packet until After is replaced.
export function unpack(buffer, reference) {
    const start = 4 + new DataView(buffer).getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, start - 4)));
    const { width, height, referenceId, hasReference } = header;
    const length = width * height * 4;
    if (
        !Number.isSafeInteger(length) ||
        length <= 0 ||
        start + length * (hasReference ? 2 : 1) !== buffer.byteLength ||
        (!hasReference && reference?.id !== referenceId)
    ) {
        throw new Error('Could not create the preview.');
    }
    if (!hasReference && reference.image.data.buffer.byteLength !== length) {
        // Detach Before from the original pair once. This releases the old
        // After plane without copying either image on initial display.
        reference.image = new ImageData(reference.image.data.slice(), width, height);
    }
    const before = hasReference
        ? new ImageData(new Uint8ClampedArray(buffer, start, length), width, height)
        : reference.image;
    const after = new ImageData(new Uint8ClampedArray(buffer, buffer.byteLength - length), width, height);
    return { header, before, after };
}

// Serialise even across a rapid leave/re-enter. Clear runs after the old
// command and before any new preview, so it cannot evict a newer reference.
export function createPreviewQueue(invoke, display, fail) {
    let running = false;
    let clear = false;
    let latest;
    let timer;
    let reference;

    async function pump() {
        if (running) return;
        running = true;
        try {
            while (clear || (latest && !timer)) {
                if (clear) {
                    clear = false;
                    await invoke('clear_compare_preview').catch(error => console.error(error));
                    continue;
                }
                const job = latest;
                try {
                    const request = { ...job, knownReferenceId: reference?.id ?? null };
                    const buffer = await invoke('compare_preview', { request });
                    if (job !== latest) continue;
                    const frame = unpack(buffer, reference);
                    reference = { id: frame.header.referenceId, image: frame.before };
                    display(frame);
                } catch (error) {
                    if (job === latest) fail(error);
                }
                if (job === latest) latest = null;
            }
        } finally {
            running = false;
        }
    }

    function flush() {
        clearTimeout(timer);
        timer = null;
        void pump();
    }

    return {
        request(job, debounce = false) {
            latest = job;
            clearTimeout(timer);
            if (debounce) timer = setTimeout(flush, 150);
            else flush();
        },
        flush,
        forgetReference() {
            reference = null;
        },
        close() {
            reference = latest = null;
            clear = true;
            flush();
        },
    };
}
