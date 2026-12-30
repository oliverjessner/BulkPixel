import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser } from './support/app-browser.mjs';

test('Retina comparison uses exact export pixels, identical crops and bounded canvases', async t => {
    const { page } = await appBrowser(t, { width: 800, height: 640, deviceScaleFactor: 2 });
    const subject = await page.evaluateHandle(async () => {
        const { createCompareViewer } = await import('/compare-viewer.js');
        // Fix the viewer size independently of sidebar, fonts and platform metrics.
        const element = document.querySelector('#compare-viewer');
        element.style.cssText = 'position:fixed;inset:0 auto auto 0;width:452px;height:344px;z-index:1000';
        document.body.append(element);
        const zoomChanges = [];
        const viewer = createCompareViewer(
            element,
            key => key,
            zoom => zoomChanges.push(zoom)
        );

        // Encode source coordinates in red/green. Blue distinguishes the two planes.
        const image = new ImageData(3840, 2160);
        for (let y = 0; y < image.height; y++) {
            for (let x = 0; x < image.width; x++) {
                const i = 4 * (y * image.width + x);
                image.data[i] = x % 256;
                image.data[i + 1] = y % 256;
                image.data[i + 3] = 255;
            }
        }
        const result = new ImageData(image.data.slice(), image.width, image.height);
        for (let i = 2; i < result.data.length; i += 4) result.data[i] = 255;
        viewer.setImages(image, result, true);
        return {
            viewer,
            image,
            zoomChanges,
            pixels(offset = 0) {
                return Array.from(element.querySelectorAll('canvas'), canvas => [
                    ...canvas.getContext('2d').getImageData(offset, offset, 1, 1).data,
                ]);
            },
        };
    });
    const pixels = () => subject.evaluate(s => s.pixels());
    const expected = (x, y) => [0, 255].map(blue => [x % 256, y % 256, blue, 255]);
    const view = page.locator('#compare-viewer');
    const divider = page.locator('#compare-divider');
    assert.equal(await divider.getAttribute('aria-valuenow'), '50');
    const box = await divider.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.dblclick(x, y);
    await page.mouse.dblclick(x, box.y + 10);
    assert.equal(await view.getAttribute('data-zoom'), 'fit');
    assert.deepEqual(await subject.evaluate(s => s.zoomChanges), []);
    await page.mouse.dblclick(x - 70, y);
    assert.equal(await view.getAttribute('data-zoom'), '100');
    assert.deepEqual(await pixels(), expected(1468, 736));
    await page.mouse.dblclick(x - 70, y);
    assert.equal(await view.getAttribute('data-zoom'), 'fit');
    assert.deepEqual(await subject.evaluate(s => s.zoomChanges), ['100', 'fit']);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 90, y, { steps: 4 });
    await page.mouse.up();
    assert.equal(await divider.getAttribute('aria-valuenow'), '70');
    await divider.press('Shift+ArrowLeft');
    assert.equal(await divider.getAttribute('aria-valuenow'), '60');

    await subject.evaluate(s => s.viewer.setZoom('100'));
    const canvas = view.locator('canvas').first();
    assert.deepEqual(await canvas.evaluate(c => [c.width, c.height]), [904, 688]);
    // At 100%, the pane samples exactly (3840 - 904) / 2 and (2160 - 688) / 2.
    assert.deepEqual(await pixels(), expected(1468, 736));
    await subject.evaluate(s => s.viewer.setMode('side'));
    assert.deepEqual(await pixels(), expected(1694, 736));
    assert.deepEqual(await subject.evaluate(s => s.zoomChanges), ['100', 'fit']);

    await view.press('ArrowRight');
    await page.waitForFunction(s => s.pixels()[0][0] === 1726 % 256, subject);
    assert.deepEqual(await pixels(), expected(1726, 736));
    await page.keyboard.down('Space');
    const before = expected(1726, 736)[0];
    assert.deepEqual(await pixels(), [before, before]);
    await page.keyboard.up('Space');
    assert.deepEqual(await pixels(), expected(1726, 736));
    await subject.evaluate(s => s.viewer.setImages(s.image, s.image, false));
    assert.deepEqual(await pixels(), [before, before]);

    for (const zoom of ['200', '400']) {
        await subject.evaluate((s, value) => s.viewer.setZoom(value), zoom);
        const [red, green] = (await pixels())[0];
        const adjacent = await subject.evaluate((s, offset) => s.pixels(offset)[0], Number(zoom) / 100);
        assert.deepEqual(adjacent, [(red + 1) % 256, (green + 1) % 256, 0, 255]);
    }
    await subject.evaluate(s => s.viewer.clear(false));
    assert.deepEqual(await canvas.evaluate(c => [c.width, c.height]), [0, 0]);
    assert.equal(await view.getAttribute('data-mode'), 'side');
    assert.equal(await view.getAttribute('data-zoom'), 'fit');
    assert.equal(await divider.getAttribute('aria-valuenow'), '60');
    await subject.evaluate(s => {
        const panorama = new ImageData(30000, 11);
        panorama.data.fill(255);
        s.viewer.setImages(panorama, panorama, true);
    });
    assert.deepEqual(await canvas.evaluate(c => [c.width, c.height]), [452, 1]);
    assert.deepEqual((await pixels())[0], [255, 255, 255, 255]);
    await subject.evaluate(s => s.viewer.dispose());
    assert.equal(await view.locator('*').count(), 0);
});
