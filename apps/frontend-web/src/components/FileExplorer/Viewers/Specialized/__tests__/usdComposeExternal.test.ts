import { DefaultLoadingManager } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseUsdData } from '../usdParse';
import { composeUsd } from '../usdImport';
import { ascii } from './threeCrafted';

// SE-46 left USDComposer reaching URLs through DefaultLoadingManager for a
// texture the package does not hold. composeUsd gives it no manager, so a URL
// modifier somebody set on the global manager is never asked.

const texturedUsda = (): string => [
    '#usda 1.0',
    '(',
    '    defaultPrim = "Root"',
    ')',
    '',
    'def Xform "Root"',
    '{',
    '    def Mesh "Tri"',
    '    {',
    '        int[] faceVertexCounts = [3]',
    '        int[] faceVertexIndices = [0, 1, 2]',
    '        point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]',
    '        rel material:binding = </Root/Mat>',
    '    }',
    '',
    '    def Material "Mat"',
    '    {',
    '        token outputs:surface.connect = </Root/Mat/Surface.outputs:surface>',
    '',
    '        def Shader "Surface"',
    '        {',
    '            uniform token info:id = "UsdPreviewSurface"',
    '            color3f inputs:diffuseColor.connect = </Root/Mat/Tex.outputs:rgb>',
    '            token outputs:surface',
    '        }',
    '',
    '        def Shader "Tex"',
    '        {',
    '            uniform token info:id = "UsdUVTexture"',
    '            asset inputs:file = @external-texture.png@',
    '            float3 outputs:rgb',
    '        }',
    '    }',
    '}',
    '',
].join('\n');

describe('composeUsd', () => {
    afterEach(() => {
        DefaultLoadingManager.setURLModifier(undefined);
        vi.unstubAllGlobals();
    });

    it('does not ask the global loading manager for a texture the package does not hold', async () => {
        const asked: string[] = [];
        DefaultLoadingManager.setURLModifier((url) => {
            asked.push(url);
            return 'https://example.invalid/' + url;
        });
        const images: string[] = [];
        vi.stubGlobal(
            'Image',
            class {
                set src(value: string) {
                    images.push(value);
                }
            },
        );

        const scene = await composeUsd(parseUsdData(ascii(texturedUsda())));

        expect(scene.getObjectByName('Tri')).toBeDefined();
        expect(asked).toEqual([]);
        expect(images).toEqual([]);
    });
});
