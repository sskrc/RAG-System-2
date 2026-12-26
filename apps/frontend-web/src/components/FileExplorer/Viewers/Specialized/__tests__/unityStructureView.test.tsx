import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import UnityStructureView from '../UnityStructureView';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe('UnityStructureView', () => {
    it('shows the objects of a scene whose transform is empty or names a child with no id', () => {
        const scene = [
            '%YAML 1.1',
            '--- !u!1 &100\nGameObject:\n  m_Name: Player',
            '--- !u!4 &400\nTransform:\n  m_GameObject: {fileID: 100}\n  m_Children:\n  - {}\n  -',
            '--- !u!4 &401\nTransform:',
        ].join('\n');
        const html = renderToStaticMarkup(<UnityStructureView value={scene} filename="level.unity" />);
        expect(html).toContain('Player');
    });
});
