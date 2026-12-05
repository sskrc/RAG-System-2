/**
 * Reads a STEP file into meshes with occt-import-js, off the page.
 *
 * occt's embind glue builds its functions with `new Function`, which the app's
 * CSP does not allow (spa-csp-2026-10-05.md). A worker runs under the CSP its
 * own script is served with, not the page's: Caddy serves this one
 * (`/assets/stepImport.worker-*`, setup/container/80-caddy.sh) with `'unsafe-eval'` added,
 * so the eval stays in a context with no DOM and no cookies. Meshing a large
 * part no longer holds the page's thread either.
 *
 * The file name is what that Caddy rule matches (stepImportWorker.test.ts).
 */
import occtImportJs, { type OcctImportInstance } from 'occt-import-js';
import occtWasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';
import type { StepImportRequest, StepImportResponse, StepMesh } from './stepImport';

let occt: Promise<OcctImportInstance> | null = null;

const loadOcct = () => {
    if (!occt) {
        occt = occtImportJs({
            locateFile: (path) => path.endsWith('.wasm') ? occtWasmUrl : path,
        });
        occt.catch(() => { occt = null; });
    }
    return occt;
};

self.onmessage = async (event: MessageEvent<StepImportRequest>) => {
    const { id, buffer, format } = event.data;
    let response: StepImportResponse;
    const transfer: ArrayBuffer[] = [];
    try {
        const kernel = await loadOcct();
        const content = new Uint8Array(buffer);
        const result = format === 'iges' ? kernel.ReadIgesFile(content, null)
            : format === 'brep' ? kernel.ReadBrepFile(content, null)
                : kernel.ReadStepFile(content, null);
        const meshes: StepMesh[] = (result.success ? result.meshes ?? [] : []).map((mesh) => {
            const position = Float32Array.from(mesh.attributes.position.array);
            const normal = mesh.attributes.normal ? Float32Array.from(mesh.attributes.normal.array) : null;
            const index = Uint32Array.from(mesh.index.array);
            transfer.push(position.buffer, index.buffer);
            if (normal) transfer.push(normal.buffer);
            return { name: mesh.name, color: mesh.color, brepFaces: mesh.brep_faces ?? [], position, normal, index };
        });
        response = { id, meshes };
    } catch (error) {
        response = { id, error: error instanceof Error ? error.message : String(error) };
    }
    self.postMessage(response, { transfer });
};
