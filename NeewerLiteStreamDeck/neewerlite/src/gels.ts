import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import streamDeck from '@elgato/streamdeck';
import { BUNDLED_GELS } from './gels_data';

export type Gel = {
    id: string;
    name: string;
    hue: number; // 0–360
    saturation: number; // 0–100
    transmissionPercent: number; // 0–100, 100 = no light loss
    category: string; // "CC" | "Creative" | "Diffusion"
    manufacturer: string;
    code: string;
};

/** The database NeewerLite keeps on disk; its "gels" list is what the app's Gels tab shows. */
const APP_DATABASE = path.join(homedir(), 'Library', 'Application Support', 'NeewerLite', 'database.json');

let cache: { mtimeMs: number; gels: Gel[] } | undefined;

function readAppGels(): Gel[] | undefined {
    try {
        const { mtimeMs } = statSync(APP_DATABASE);
        if (cache && cache.mtimeMs === mtimeMs) return cache.gels;
        const parsed = JSON.parse(readFileSync(APP_DATABASE, 'utf8'));
        const gels: Gel[] = [];
        for (const g of Array.isArray(parsed?.gels) ? parsed.gels : []) {
            if (typeof g?.id !== 'string' || typeof g?.name !== 'string') continue;
            const hue = Number(g.hue);
            const saturation = Number(g.saturation);
            if (!Number.isFinite(hue) || !Number.isFinite(saturation)) continue;
            const transmission = Number(g.transmissionPercent);
            gels.push({
                id: g.id,
                name: g.name,
                hue,
                saturation,
                transmissionPercent: Number.isFinite(transmission) ? transmission : 100,
                category: typeof g.category === 'string' ? g.category : 'Creative',
                manufacturer: typeof g.manufacturer === 'string' ? g.manufacturer : '',
                code: typeof g.code === 'string' ? g.code : '',
            });
        }
        if (gels.length === 0) return undefined;
        cache = { mtimeMs, gels };
        return gels;
    } catch (err) {
        streamDeck.logger.debug('Could not read gels from the app database, using the bundled list:', err);
        return undefined;
    }
}

/** Gels in the app's order, optionally limited to one category ("all" or unset = every gel). */
export function listGels(category?: string): Gel[] {
    const all = readAppGels() ?? BUNDLED_GELS;
    if (!category || category === 'all') return all;
    const filtered = all.filter((g) => g.category === category);
    return filtered.length > 0 ? filtered : all;
}

/** `#rrggbb` for a hue (0–360) and saturation (0–100) at full value. */
export function hsvHex(hue: number, saturation: number): string {
    const h = (((hue % 360) + 360) % 360) / 60;
    const s = Math.max(0, Math.min(100, saturation)) / 100;
    const x = 1 - Math.abs((h % 2) - 1);
    const [r, g, b] = [
        [1, x, 0],
        [x, 1, 0],
        [0, 1, x],
        [0, x, 1],
        [x, 0, 1],
        [1, 0, x],
    ][Math.min(5, Math.floor(h))];
    const channel = (v: number) =>
        Math.round((1 - s + s * v) * 255)
            .toString(16)
            .padStart(2, '0');
    return `#${channel(r)}${channel(g)}${channel(b)}`;
}
