import { describe, expect, it } from 'vitest';
import { displayedOrientation } from '../photoOrientation';

describe('displayedOrientation', () => {
    it('adds the session turns to the orientation from before them, not to a refreshed one (PA-148)', () => {
        // Before the server answers: the detail still says normal.
        expect(displayedOrientation('Horizontal (normal)', 'Horizontal (normal)', 90)).toBe('Rotate 90 CW');
        // After the server rotated it and the detail was fetched again.
        expect(displayedOrientation('Rotate 90 CW', 'Horizontal (normal)', 90)).toBe('Rotate 90 CW');
        expect(displayedOrientation('6', '1', 270)).toBe('Rotate 270 CW');
    });

    it('shows the current orientation when nothing was turned in this session', () => {
        expect(displayedOrientation('Rotate 180', 'Horizontal (normal)', 0)).toBe('Rotate 180');
        expect(displayedOrientation(null, null, 0)).toBeNull();
    });
});
